import type { z } from 'zod';

import { DougsSchemaError } from './errors';
import { connection, HttpClient, type ConnectionOptions, type Query } from './http';
import type { Cents } from './money';
import {
  expenseAmountChanges,
  expensePayload,
  mergeDeep,
  mileagePayload,
  uploadMimeType,
  type ExpenseInput,
  type MileageInput,
} from './payloads';
import * as schemas from './schemas';
import { login, type MfaHandler } from './login';
import { SessionAuthenticator, type DougsAuth } from './session';

/** Read-only company collections confirmed against the live API. */
export const COMPANY_COLLECTIONS = [
  'partners',
  'cars',
  'accounts',
  'attachments',
  'declarations',
  'vendor-invoices',
  'sales-invoices',
  'customers',
  'suppliers',
] as const;

export type CompanyCollection = (typeof COMPANY_COLLECTIONS)[number];

export type CategoryType = 'expense' | 'revenue';

export type OperationsQuery = { type?: string; validated?: boolean; date?: string };

/** The operations endpoint caps pages at 500 items. */
export const OPERATIONS_PAGE_SIZE = 500;

export type DougsClientOptions = ConnectionOptions & {
  auth: DougsAuth;
  /** Provides the verification code Dougs sends by email when a login needs a second factor. */
  onMfaChallenge?: MfaHandler;
  now?: () => number;
};

export class DougsClient {
  private readonly http: HttpClient;
  private readonly session: SessionAuthenticator;

  constructor(options: DougsClientOptions) {
    const now = options.now ?? Date.now;
    const base = connection(options);
    const anonymous = new HttpClient(base);
    const context = { http: anonymous, now, onMfaChallenge: options.onMfaChallenge };
    this.session = new SessionAuthenticator(options.auth, (email, password) => login(context, email, password), now);
    this.http = new HttpClient({ ...base, auth: this.session });
  }

  sessionToken(): Promise<string> {
    return this.session.token();
  }

  getMe(): Promise<schemas.User> {
    return this.get('/users/me', schemas.userSchema);
  }

  getCompany(companyId: number): Promise<schemas.ApiRecord> {
    return this.get(`/companies/${companyId}`, schemas.recordSchema);
  }

  listCars(companyId: number): Promise<schemas.Car[]> {
    return this.get(`/companies/${companyId}/cars`, schemas.carSchema.array());
  }

  listPartners(companyId: number): Promise<schemas.Partner[]> {
    return this.get(`/companies/${companyId}/partners`, schemas.partnerSchema.array());
  }

  listCategories(companyId: number, type: CategoryType, search?: string): Promise<schemas.Category[]> {
    const query = { type, full: true, search: search || undefined };
    return this.get(`/companies/${companyId}/categories`, schemas.categorySchema.array(), query);
  }

  listCollection(companyId: number, collection: CompanyCollection): Promise<schemas.ApiRecord[]> {
    return this.get(`/companies/${companyId}/${collection}`, schemas.recordSchema.array());
  }

  listVendorInvoices(companyId: number): Promise<schemas.VendorInvoice[]> {
    return this.get(`/companies/${companyId}/vendor-invoices`, schemas.vendorInvoiceSchema.array());
  }

  async *iterateOperations(companyId: number, filter: OperationsQuery = {}): AsyncGenerator<schemas.Operation> {
    for (let offset = 0; ; offset += OPERATIONS_PAGE_SIZE) {
      const query = { ...filter, limit: OPERATIONS_PAGE_SIZE, offset };
      const page = await this.get(`/companies/${companyId}/operations`, schemas.operationSchema.array(), query);
      yield* page;
      if (page.length < OPERATIONS_PAGE_SIZE) {
        return;
      }
    }
  }

  async listOperations(companyId: number, filter?: OperationsQuery): Promise<schemas.Operation[]> {
    const operations: schemas.Operation[] = [];
    for await (const operation of this.iterateOperations(companyId, filter)) {
      operations.push(operation);
    }
    return operations;
  }

  getOperation(companyId: number, operationId: number): Promise<schemas.Operation> {
    return this.get(`/companies/${companyId}/operations/${operationId}`, schemas.operationSchema);
  }

  registerExpense(companyId: number, expense: ExpenseInput): Promise<schemas.Operation> {
    return this.createOperation(companyId, expensePayload(expense));
  }

  registerMileageAllowance(companyId: number, mileage: MileageInput): Promise<schemas.Operation> {
    return this.createOperation(companyId, mileagePayload(mileage));
  }

  /** Dougs has no PATCH: the full operation is read, merged with `changes` and posted back. */
  updateOperation(companyId: number, operationId: number, changes: Record<string, unknown>) {
    return this.rewriteOperation(companyId, operationId, () => changes);
  }

  /** Gives a single-category expense a new total, its VAT split recomputed from the rate already booked. */
  updateExpenseAmount(companyId: number, operationId: number, amountCents: Cents): Promise<schemas.Operation> {
    return this.rewriteOperation(companyId, operationId, (current) => expenseAmountChanges(current, amountCents));
  }

  validateOperation(companyId: number, operationId: number): Promise<schemas.Operation> {
    return this.updateOperation(companyId, operationId, { validated: true });
  }

  invalidateOperation(companyId: number, operationId: number): Promise<schemas.Operation> {
    return this.updateOperation(companyId, operationId, { validated: false });
  }

  async deleteOperation(companyId: number, operationId: number): Promise<void> {
    await this.http.request('DELETE', `/companies/${companyId}/operations/${operationId}`);
  }

  async uploadVendorInvoice(companyId: number, fileName: string, content: Uint8Array): Promise<schemas.VendorInvoice> {
    const query = { filename: fileName, type: 'attachment' };
    const form = fileForm(fileName, content);
    return this.send('POST', `/companies/${companyId}/vendor-invoices`, schemas.vendorInvoiceSchema, { form, query });
  }

  /** Attaches a receipt or any other proof to an operation, like the web app's "add a document" button. */
  attachFile(
    companyId: number,
    operationId: number,
    fileName: string,
    content: Uint8Array,
  ): Promise<schemas.Operation> {
    const path = `/companies/${companyId}/operations/${operationId}/source-document-attachments/actions/create-from-formdata`;
    return this.send('POST', path, schemas.operationSchema, { form: fileForm(fileName, content) });
  }

  /** Downloads a stored document, given the `filePath` found on invoices and attachments. */
  async downloadFile(filePath: string): Promise<Uint8Array> {
    const response = await this.http.request('GET', filePath);
    return new Uint8Array(await response.arrayBuffer());
  }

  private async rewriteOperation(
    companyId: number,
    operationId: number,
    changesFor: (current: schemas.Operation) => Record<string, unknown>,
  ): Promise<schemas.Operation> {
    const path = `/companies/${companyId}/operations/${operationId}`;
    const current = await this.get(path, schemas.operationSchema);
    const json = mergeDeep(current, changesFor(current));
    return this.send('POST', path, schemas.operationSchema, { json, idempotent: true });
  }

  private createOperation(companyId: number, payload: unknown): Promise<schemas.Operation> {
    return this.send('POST', `/companies/${companyId}/operations`, schemas.operationSchema, { json: payload });
  }

  private get<S extends z.ZodType>(path: string, schema: S, query?: Query): Promise<z.infer<S>> {
    return this.send('GET', path, schema, { query });
  }

  private async send<S extends z.ZodType>(
    method: string,
    path: string,
    schema: S,
    opts: Parameters<HttpClient['json']>[2],
  ): Promise<z.infer<S>> {
    const result = schema.safeParse(await this.http.json(method, path, opts));
    if (!result.success) {
      throw new DougsSchemaError(path, result.error.issues);
    }
    return result.data;
  }
}

function fileForm(fileName: string, content: Uint8Array): FormData {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(content)], { type: uploadMimeType(fileName) }), fileName);
  return form;
}

import type { components, operations, paths } from './api-schema';

export type { components, operations, paths };

type EmptyOpenApiObject = Record<string, never>;

export type NormalizeOpenApiType<T> = [T] extends [never]
  ? never
  : T extends EmptyOpenApiObject
    ? string
    : T extends ReadonlyArray<infer U>
      ? Array<NormalizeOpenApiType<U>>
      : T extends object
        ? { [K in keyof T]: NormalizeOpenApiType<T[K]> }
        : T;

export type ApiPaths = paths;
export type ApiOperations = operations;
export type ApiSchemas = {
  [K in keyof components['schemas']]: NormalizeOpenApiType<components['schemas'][K]>;
};
export type ApiPathKey = keyof paths;

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export type ExtractJsonResponse<T> = T extends {
  content: { 'application/json': infer R };
}
  ? NormalizeOpenApiType<R>
  : void;

export type OperationSuccessResponse<Op> = Op extends { responses: infer R }
  ? 200 extends keyof R
    ? ExtractJsonResponse<R[200]>
    : 201 extends keyof R
      ? ExtractJsonResponse<R[201]>
      : 202 extends keyof R
        ? ExtractJsonResponse<R[202]>
        : void
  : never;

export type OperationRequestBody<Op> = Op extends {
  requestBody?: { content: { 'application/json': infer B } };
}
  ? NormalizeOpenApiType<B>
  : Op extends {
        requestBody: { content: { 'application/json': infer BReq } };
      }
    ? NormalizeOpenApiType<BReq>
    : never;

export type PathMethodOperation<
  P extends keyof paths,
  M extends HttpMethod,
> = M extends keyof paths[P] ? NonNullable<paths[P][M]> : never;

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.0] - 2026-12-05

### Fixed

- **`queryAll()` and `queryCollectionAll()` returned rows out of order.** Pages are fetched in
  parallel and were appended as they arrived, so a slow page ended up after later ones. With
  `maxResults`, the final cut then kept the wrong rows. Pages are now appended in server order.
  Affects `findAllBy()`, other finders whose results span several pages (a `maxResults` above the
  page size), and relationship loading.
- **Failed writes were sent up to nine times, and a create could make duplicates.** Writes had two
  retry layers, and the outer one, meant for concurrency conflicts, retried every error. It now
  retries only concurrency conflicts: an HTTP 409 (still retried by both layers, as before) or a
  conflict reported in `OperationResult`. Any other failure now gets up to `retries + 1` attempts
  instead of `(retries + 1) × (concurrencyRetries + 1)`, so a write that used to succeed after more
  failures than that now fails. With the default options, a write that fails with a 400 is sent once
  instead of three times; a write that fails with a 429 is sent three times instead of nine; and an
  `update()` or `delete()` that fails with a 5xx, a timeout, a network error or invalid JSON is sent
  three times instead of nine. See *Changed* for `create()`.
- **`Date` values were silently dropped from writes.** `create({ TargetDate: new Date() })` sent no
  `TargetDate` (an `update()` with only dates sent no request at all), and a model constructor
  turned a `Date` into `{}`. Models now keep dates, and repository writes send them as ISO 8601
  strings, also inside nested objects and arrays. `getChanges()` compares two dates by time; a
  `Date` replacing a string, such as the ISO string Rally returns, counts as a change. An invalid
  `Date` in a value that is written makes a repository write throw `RallyValidationError`, naming
  the field path, before any request is made (tag lookups included). `RallyClient` writes called
  directly now reject an invalid `Date` too, naming its path in the request body, instead of sending
  `null`, which cleared the field.
- **Assigning a relation on a typed model threw `TypeError`.** `defect.Owner = user` failed (outside
  strict mode it was silently ignored) because relation properties had no setter. They now accept a
  plain reference object, a ref string (for a single relation), a saved entity, a `LazyLink` to a
  single object, an array of these for collections, or `null` to clear a single relation. For a
  relation that declares `isCollection`, as the built-in and generated models do, a collection only
  takes an array and a single relation never does: the other shape throws `RallyValidationError`. A
  nested array throws too. In a collection a string is a name (for `Tags`, a tag name), not a ref.
  The setter does not check the type of the entity assigned. Unsaved entities are refused, in
  collections too: to add tags by name, assign the names.
  - A loaded entity is stored as its reference fields only (`_ref`, `_type`, `_refObjectName`,
    `_refObjectUUID`, `ObjectID`), never with its datasource. When it has a positive `ObjectID` but
    no `_ref`, the `_ref` is built from its model's entity type; a base `RallyEntity`, which has
    none, is written as `{ ObjectID }`. An entity with neither, and a `LazyLink` to a collection or
    to nothing, throw `RallyValidationError`.
  - A single assigned entity or `LazyLink` stays readable from the property. An assigned array is
    read back as plain references.
  - Assigning a value that refers to what the relation already holds (`a.Owner = a.Owner`, or an
    array with the same refs in the same order) changes nothing, and what was loaded stays readable.
    Assigning back the committed ref is not a change either. Refs are compared as Rally refs:
    absolute or relative, any letter case, ignoring a query string or trailing slash. A value with
    no ref, such as `{ ObjectID: 5 }` or a tag name, is compared as given.
- **A loaded entity stored in a field other than a relation was written whole**, including its
  datasource and the API key, for example `defect.c_Reviewer = user` or `setCustomField('Owner',
  user)`. Entities are now kept by reference in `_data`, snapshots and `toJSON()`, and written the
  way a relation references them: `{ _ref }`, with the `_ref` built from the model's entity type
  when missing, or `{ ObjectID }` for a base `RallyEntity`. An entity with neither a valid `_ref`
  nor a positive `ObjectID` throws `RallyValidationError`. Because the entity is held by reference,
  later changes to it are its own changes, not the holder's, and `toJSON()` and `getChanges()`
  return that same entity. The same leak affected `create()` given an entity, which now writes the
  entity's data, and a model constructor given an entity, which now copies that entity's data
  instead of its internals. An entity found in the data given to a constructor is kept as is, by
  reference; only the relation setter reduces it to its reference fields.
- **A ref that was not exactly `/type/id` or an absolute URL was dropped from writes**, for example
  `Owner: { _ref: '/user/2/' }`, a relative ref with a query string, or a relative ref keeping the
  `/slm/webservice/v2.0` prefix in any letter case, at any depth of the payload. Such `_ref` values
  are now written in canonical form (`/user/2`), keeping their letter case.
- **`Tags` given as objects with only an `ObjectID`, or as `Tag` entities without a `_ref`, were
  dropped or looked up by name.** They are now sent as tag references. A tag object's `_ref` is
  written in canonical form, and each tag ref is sent once, whatever its form or letter case.
  Strings are still tag names, even ones shaped like refs (Rally may hold tags named `/tag/36`):
  give a tag ref as `{ _ref }`. Objects with a `Name` (also one with an empty `_ref`, which used to
  be sent as is) and unsaved `Tag` entities with a `Name` are resolved by name. Loaded `Tag`
  entities kept in `_data`, as `setCustomField('Tags', tags)` stores them, used to be dropped from
  the write, which then replaced the defect's tags with only the other ones; they are now sent. A
  saved base `RallyEntity` with no valid `_ref` is taken as a tag (`/tag/<ObjectID>`); a saved
  entity of another type, and a `Tag` entity with neither a reference nor a name, throw
  `RallyValidationError`.
- `setCustomField()` and `setCustomFields()` kept returning a loaded relation from the cache after
  replacing its value. The cache entry is now dropped.

### Changed

- **`create()` is no longer retried when Rally may already have applied it.** After a 5xx, a
  timeout, a 200 with invalid JSON, a network error once the connection is open, or any other error
  `fetch` rejects with, a create is sent once and the error is thrown: check whether the entity
  exists before creating it again. A `was not retried` warning naming the type is logged when this
  happens while retries were left. The error message keeps its `Retryable:` prefix, which here only
  describes the kind of failure. A create is still retried after a 429 or 409, and when the
  connection could not be opened: an error with code `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`,
  `EHOSTUNREACH`, `ENETUNREACH` or `UND_ERR_CONNECT_TIMEOUT`, on the error `fetch` rejects with or
  up to five levels down its `cause` chain (an `AggregateError` counts when all its errors do).
  Node's connect timeout is 10 seconds, so with a `timeoutMs` below that a stalled connection ends
  as a `RallyTimeoutError` and is not retried. The same rule applies to the tags `create()`,
  `update()` and `save()` create for new tag names: when creating one fails, the tag is looked up
  again by name, and if it is still missing the write fails with `RallyOperationError` before the
  entity itself is sent.
- When `fetch` itself rejects, the resulting `RallyNetworkError` or `RallyTimeoutError` now carries
  the original error as `cause`. A custom `fetch` that rejects with one of the connect-phase codes
  above and a message that does not mention `fetch` now produces a `RallyNetworkError` instead of
  the raw error, and a `TypeError` of that kind is now retried.
- A request body that cannot be serialized now fails once, before the request is queued. A body
  whose `toJSON()` throws used to be retried like a failed request.

## [2.1.0] - 2026-10-01

### Added

- **The built-in models declare their fields with real types.** They used to type every field as
  `any`. Each standard field now has the type Rally returns: `Name?: string`,
  `PlanEstimate?: number | null`, `CreationDate?: string | Date`. Dropdowns list Rally's values but
  accept any string (`'Defined' | … | (string & {})`), so workspace-specific values keep compiling.
  Relations stay `any` (a loaded model or a `LazyLink` at runtime), and custom fields keep working
  through the index signature.
- **`select` narrows the result type without `as const`.** The finders take the select list as a
  `const` type parameter, so the selected fields of an inline list are required in the result type.
- `create()` returns `Persisted<T>`, whose `ObjectID` is always a number, so code such as
  `repo.delete(created.ObjectID)` type-checks. `delete()` and `findOne()` accept an undefined id in
  their types, like `update()` already did, and still throw `RallyValidationError` at runtime.
- Generator options: `--open-enums` (dropdowns typed as their values plus any string) and
  `--exclude-custom-fields` (leave out `c_*` fields). The shipped models are generated with both.

### Fixed

- **Queries with three or more AND/OR terms silently returned nothing.** Rally's query grammar is
  strictly binary — `((A) OR (B) OR (C))` and `((A))` are parse errors — but every query builder
  joined terms flat. Affected: `where` with 3+ fields, `$in`/array values with 3+ items, `$or`/`$and`
  with 3+ branches, operator objects with 3+ operators, dotted `select` paths such as
  `Owner.DisplayName` when the results point at 3+ distinct related objects (the relation stayed
  unloaded), inverse relationship loads, and tag lookups by name (a write with 3+ string tags could
  create duplicate tags). Terms are now nested pairwise: `(((A) OR (B)) OR (C))`.
- **Rally query errors are no longer reported as "0 results".** Rally answers a query it cannot parse
  with HTTP 200 and the reason in `QueryResult.Errors`; the client now throws `RallyOperationError`
  (with `rallyErrors`) instead of returning an empty page. Such errors are not retried.
- **`find()` and `findBy()` ignored `maxResults`.** They always read a single page (200 records by
  default), so `maxResults: 4000` returned 200, and `maxResults: 10` could return up to 200. With
  `maxResults` they now page until they have that many results, using pages of up to 2000 unless
  `pagesize` is set. Without it they still read one page. `findOneBy()` stays a single one-row request.
- **CommonJS projects could not load the package at all** (`ERR_PACKAGE_PATH_NOT_EXPORTED`, e.g. a
  project without `"type": "module"` run through `tsx`). The exports map now has a `default`
  condition, so those projects work through `tsx`, or with plain `require()` on Node.js 20.19+ / 22.12+.
  Older Node.js versions get Node's own `ERR_REQUIRE_ESM`, which names the fix.
- **`validate()` rejected entities exactly as Rally returned them.** Two causes:
  - The generator dropped the empty value `""` from dropdown lists, but Rally reports an unset
    rating as `"None"`. So a defect read with `Resolution: "None"` failed validation. Dropdown
    lists now include `""`, plus `"None"` for ratings. A dropdown whose only value is `""`
    (unconfigured in the source workspace) no longer gets a list at all.
  - `validate()` also checked read-only fields. Rally never returns some of them
    (`FormattedIDPrefix`), and others exceed their declared length (`CommonKey`). It now checks
    writable fields only.

  On the test workspace: 300 false errors across 159 entities before, none after.
- **Generated models typed optional fields as never `null`.** Rally returns `null` for unset optional
  numbers, dates, short strings and dropdowns. They are now typed `| null`, except booleans and
  long text, which Rally never returns as `null`. This was verified against live responses.

### Changed

- **Built-in models refreshed from Rally's current metadata.** They gain the standard fields Rally
  has added since they were generated (`AI*` usage counters, `Milestone.StartDate`,
  `CommonKey`, …), plus `Feature.Defects` and `Project.CustomStates`. Seven `Milestone` counters are
  now sortable. No field or relation was removed.
- **TypeScript 5.0 or newer is required** to use the type declarations (`const` type parameters).
- **Type changes can surface compile errors** in strict TypeScript code (runtime behaviour is
  unchanged). These are code paths that misbehave at runtime:
  - using a field that was not selected as if it were present (`const n: string = story.Name`);
  - using a selected nullable field without a null check (`story.PlanEstimate / 2`);
  - assigning a value of the wrong type (`story.PlanEstimate = '3'`).

- **Dotted `select` paths through single-object relations cost no extra requests.** Rally fills
  related objects in place, at any depth, with the fields named in the request's fetch. So
  `'Owner.DisplayName'` and `'Iteration.Project.Name'` are now part of the main request. Before,
  they re-read every owner, iteration and project in batches. Objects that come back incomplete (a
  misspelt field, a `*` wildcard) are still loaded as before. Collections still use extra requests,
  and their members get the same in-place filling below them.
- The README documents how to use the package from ES module and CommonJS projects and TypeScript
  `module` settings, plus the `find`/`findBy` paging behaviour.

## [2.0.3] - 2026-09-21

Documentation-only release; no runtime changes.

### Changed

- The README now covers installation and usage only. Contributor setup moved to `CONTRIBUTING.md`
  and the npm release process to `RELEASING.md` (neither ships in the package).

## [2.0.2] - 2026-09-17

Found by auditing the query builder, `save()` and the lazy-loading path for inputs that were
turned into silence instead of the right query or an error.

### Fixed

- **`LazyLink.load()` never worked against Rally.** It passed the whole `_ref` to `findOne()`, which
  appended it to the entity path (`/project/https://…/project/42`) and got a 404. `findOne()` and
  `RallyClient.get()` now accept a relative or absolute ref in place of an ObjectID.
- **`save()` created duplicates for entities loaded without `ObjectID`.** Rally always returns `_ref`
  but only returns `ObjectID` when selected; `save()` decided create-vs-update on `ObjectID` alone.
  It now derives the id from `_ref`, and refuses to save an entity whose `_ref` yields no id.
  `remove()` accepts `_ref`-only entities the same way.
- **Empty lists silently widened queries to everything.** `{ Field: [] }`, `{ Field: { $in: [] } }` and
  `$or: []` dropped their condition; they now translate to a predicate that matches nothing
  (`(ObjectID = 0)`), so `where: { ObjectID: { $in: idsFromAnotherQuery } }` returns no rows when
  the list is empty. `null` items inside `$in` become `(Field = null)` alternatives instead of being
  discarded, and a non-array `$in` operand throws `RallyValidationError`.
- **`Date` values in `where` produced wrong results.** They were serialised with `Date#toString()`
  (a locale string Rally silently mismatches: `CreationDate > someDate` returned 0 rows) and, as a
  plain value, were mistaken for a nested filter object and dropped. Dates are now ISO 8601 in every
  position; an invalid `Date` throws.

### Changed

- README: the *Lazy Relationships* example selected the relationship, which eager-loads it in 2.x;
  it now shows the case that actually yields a `LazyLink`.
- The live write suite covers `save()` on an entity loaded without `ObjectID`.

## [2.0.1] - 2026-09-17

### Fixed

- `where` operators `$eq` / `$ne` with a `null` operand now produce Rally's `(Field = null)` /
  `(Field != null)`. They were silently dropped, so `{ WorkProduct: { $ne: null } }` queried without
  any filter and returned the whole entity type. Other operators reject `null` with a
  `RallyValidationError`; `undefined` operands are still skipped as optional filters.
- `findOne()` throws `RallyValidationError` when called without an ObjectID or `where` object
  (`undefined`, `null`, blank string). It previously fell through to an unfiltered query and returned
  an arbitrary entity of the type — typically after an `ObjectID` that was never selected.

## [2.0.0] - 2026-09-17

First release published to npm. Versions 1.0.0 and 1.1.0 below only ever existed in the
repository history.

### Added

- **Model generator CLI** — `npx rallyorm generate` reads the TypeDefinitions of a workspace
  and emits TypeScript models with typed property declarations (enum values become literal
  unions), field metadata, relations, a `GENERATED_MODELS` array and a `GeneratedRallyDataSource`
  with typed getters. Flags: `--api-key`, `--workspace`, `--output`, `--base-url`, `--include`,
  `--base-import`. Duplicate type names coming from several workspace contexts are deduplicated.
- **Dynamic model registry** — `RallyDataSource({ models: [...] })` registers extra model classes
  at runtime. They override the built-in model with the same `entityType`, and the built-in getters
  (`ds.defects`, `ds.userStories`, …) return the override. `getModelRegistry()` exposes the result.
- **Unified `select` query option** replacing `fetch` + `include`. Plain names are fetched as
  scalars or eager-loaded when they name a relation; dot paths (`'Owner.DisplayName'`) fetch the
  base field and eager-load the nested path; `'*'` maps to `fetch=true`.
- **Type-filtered eager loading** for polymorphic collections:
  `'WorkProducts[HierarchicalRequirement].TestCases'` loads the whole collection but only descends
  into work products of the given type.
- **Typed `select` results** — `SelectResult<T, S>` and `IFindOptionsWithSelect<S>` (exported from the
  package root). With a model that declares typed properties and a select list passed `as const`,
  the selected top-level fields become required in the result type.
- **Progress telemetry** — `telemetry: true` renders live progress bars for paginated queries and
  relationship loads as a sticky terminal header, buffering log output underneath; `onProgress`
  receives the same `IRallyProgressEvent`s programmatically. Polymorphic relation loads report one
  shared bar plus a sub-bar per source entity type.
- **Richer field metadata** — `IFieldDefinition` gained `isCustom`, `hidden`, `filterable`,
  `sortable`, `maxFractionalDigits` and `note`; `IRelationDefinition` gained `readOnly`. The engine
  uses it: read-only fields are stripped from create/update payloads, `where` clauses on
  non-filterable fields and `order` on non-sortable fields log a warning, and `validate()` checks
  `maxFractionalDigits`.
- **Relationship loader options** `collectionConcurrency` (default `10`) and
  `inverseQueryChunkSize` (default `50`); large inverse queries are chunked. Scalar leaves in a
  select list are skipped silently instead of being treated as unknown relations.
- **New built-in models** `Workspace`, `WorkspaceConfiguration`, `Initiative` and `StrategicTheme`
  (exported as `Theme`), plus `ds.workspaces`, `ds.workspaceConfigurations`, `ds.initiatives`.
- `RALLY_MAX_CONCURRENT_REQUESTS` environment variable as the default request-queue concurrency.
- Release tooling: `release:check` (lint, tests, build, built-package smoke test, `npm pack`
  dry run), `release:check:live`, and a `prepublishOnly` gate that refuses to publish without a
  passing live Rally validation. Live integration suites for reads, fixtures and sandbox writes.

### Changed

- **Breaking:** `IFindOptions.fetch` and `IFindOptions.include` were replaced by `select`.
  Passing the old keys logs a warning and they are ignored.
- **Breaking:** the built-in models are now generated from Rally metadata and limited to the
  standard artifact, test, timebox, portfolio and organisation types (`Attachment`, `Defect`,
  `Feature`, `HierarchicalRequirement`/`UserStory`, `Initiative`, `Iteration`, `Milestone`,
  `Project`, `Release`, `StrategicTheme`/`Theme`, `Tag`, `Task`, `TestCase`, `TestCaseResult`,
  `TestCaseStep`, `TestFolder`, `TestSet`, `User`, `Workspace`, `WorkspaceConfiguration`).
  The hand-written models and datasource getters for every other type (builds, changesets, VSM,
  capacity planning, apps, analytics, permissions, …) were removed; generate them for your
  workspace with `npx rallyorm generate` instead.
- **Breaking:** `UserStory` is an alias of the `HierarchicalRequirement` class and `Theme` an
  alias of `StrategicTheme`, whose `entityType` is `portfolioitem/strategictheme`
  (previously `portfolioitem/theme`).
- Model field validation is opt-in (`entity.validate()` / `getErrors()`); nothing is validated
  implicitly on `save`.

### Removed

- **Breaking:** the `models: 'generated'` datasource option. It loaded a stub from inside the
  package that is always empty in a consumer's `node_modules`. Pass the generated `GENERATED_MODELS`
  array (or use `GeneratedRallyDataSource`) instead.
- The dot-notation type filter (`'WorkProducts.HierarchicalRequirement.TestCases'`) that existed
  briefly during development: it treated any segment matching a registered entity type as a filter
  and broke ordinary paths such as `'Iteration.Project.Name'`. Only the bracket syntax is supported.

## [1.1.0] - 2025-05-21

### Added

- **Typed error hierarchy** — `RallyError` base class plus `RallyValidationError`,
  `RallyPermissionError`, `RallyOperationError` (carries `.rallyErrors[]` / `.rallyWarnings[]`),
  `RallyNetworkError` (carries `.statusCode`), and `RallyTimeoutError`. All six classes are
  exported from the package root, enabling consumer-side `instanceof` discrimination.
- **Injectable logger** — `IRallyClientConfig.logger` option accepts any `IRallyLogger` instance,
  bypassing the internal level-based console logger (e.g. for pino/winston integration).
- **Independent concurrency retry count** — `IRallyClientConfig.concurrencyRetries` decouples
  Rally logical concurrency-conflict retries from HTTP-level `retries`. Defaults to `retries`
  for full backward compatibility.
- **True LRU cache eviction** in `RelationshipLoader`: accessed entries are promoted to
  most-recently-used position so frequently read relationships are never evicted under load
  while the cache is below capacity.

### Changed

- All input-validation errors now throw `RallyValidationError` instead of `Error`.
- All write-permission errors now throw `RallyPermissionError` instead of `Error`.
- All Rally API operation failures now throw `RallyOperationError` instead of `Error`.
- HTTP / network errors now throw `RallyNetworkError`; timeouts throw `RallyTimeoutError`.
- `RallyRepository.save()` and `RallyRepository.create()` JSDoc now documents the
  non-atomic nature of string-based Tag resolution.

## [1.0.0] - 2025-05-20

### Added

- **RallyClient** — HTTP transport with authentication (`apiKey` or `zsessionid`), configurable concurrency queue via `p-queue`, automatic retry via `p-retry`, and write-permission guards.
- **RallyDataSource** — Factory and dependency-injection hub that wires together the client, repository, relationship loader, and model registry. Exposes typed `getRepository<T>()` helpers.
- **RallyRepository<T>** — Full CRUD repository pattern (`find`, `findBy`, `findAllBy`, `findOne`, `save`, `update`, `delete`, `remove`, `count`, `exists`) with a structured query builder supporting `$and`, `$or`, `$in`, `$contains`, and comparison operators.
- **RelationshipLoader** — Eager relationship loading with a bounded LRU cache, parallel loading capped by `RALLY_MAX_CONCURRENT_REQUESTS`, configurable depth, and support for `belongsTo`, `hasMany`, `collection`, and `inverseForeignKey` relation types.
- **RallyEntity** — Proxy-based model with dirty tracking, field-level validation (required, minLength, maxLength, min, max, enum, refType), and lazy loading via `LazyLink`.
- **Model registry** — Built-in typed models for Defect, UserStory, Feature, Task, TestCase, TestCaseStep, TestCaseResult, TestSet, TestFolder, Iteration, Release, Project, User, Tag, Attachment, Build, BuildDefinition, Changeset, Connection, Milestone, and many more. Custom models supported via `RallyEntity` extension.
- **Custom fields** — First-class support for Rally custom fields via `getCustomFields()` utility.
- **ESM-only package** — Pure ES module distribution targeting Node.js ≥18.
- **TypeScript typings** — Full declaration files shipped in `dist/`.

### Fixed

- Eliminated double serialization of entity data when `save()` is called for new (un-tracked) entities: the internal `_prepareSaveData` was previously invoked twice before the HTTP create request.

[2.2.0]: https://github.com/irongete/rallyorm/releases/tag/v2.2.0
[2.1.0]: https://github.com/irongete/rallyorm/releases/tag/v2.1.0
[2.0.3]: https://github.com/irongete/rallyorm/releases/tag/v2.0.3
[2.0.2]: https://github.com/irongete/rallyorm/releases/tag/v2.0.2
[2.0.1]: https://github.com/irongete/rallyorm/releases/tag/v2.0.1
[2.0.0]: https://github.com/irongete/rallyorm/releases/tag/v2.0.0
[1.1.0]: https://github.com/irongete/rallyorm/commit/40dc501
[1.0.0]: https://github.com/irongete/rallyorm/commit/66b505f

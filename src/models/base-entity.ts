/**
 * Base entity primitives used by every RallyORM model.
 *
 * The types and class in this module define how raw Rally records are stored,
 * validated, serialized, and exposed through model instances with lazy
 * relationship access.
 */
import { LazyLink } from '../core/lazy-link.js';
import { RallyValidationError } from '../core/errors.js';
import { getEntityTypeFromRef, isPositiveObjectId, isRallyRef, normalizeEntityType, toCanonicalRef, toComparableRef } from '../core/ref-utils.js';
import type { RallyDataSource } from '../core/rally-datasource.js';

/**
 * Raw data payload stored by a {@link RallyEntity} instance.
 *
 * This structure mirrors the WSAPI record shape and may include standard Rally
 * metadata such as `_ref`, `_type`, and `ObjectID` alongside arbitrary field
 * values.
 */
export interface IRallyEntityData {
    [key: string]: any;
    _ref?: string;
    ObjectID?: number | string;
    _type?: string;
}

/**
 * Runtime context attached to an entity instance.
 *
 * The context carries optional services, such as the owning datasource, that
 * enable lazy relationship loading and richer model behaviour.
 */
export interface IRallyEntityContext {
    dataSource?: RallyDataSource;
}

/**
 * Validation and metadata rules for a Rally field.
 *
 * Field definitions describe expected value types, nullability, enum ranges,
 * defaults, and optional reference metadata used during validation.
 */
export interface IFieldDefinition {
    type?: string;
    required?: boolean;
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    values?: any[];
    enum?: any[];
    default?: any;
    readOnly?: boolean;
    nullable?: boolean;
    refType?: string;
    inverseRef?: boolean;
    isCollection?: boolean;
    isCustom?: boolean;
    hidden?: boolean;
    filterable?: boolean;
    sortable?: boolean;
    maxFractionalDigits?: number;
    note?: string;
}

/**
 * Relationship metadata used for lazy links and include hydration.
 *
 * Relation definitions describe how a field maps to another Rally entity type,
 * whether the relation is inverse or collection-based, and which foreign key
 * should be used during loading.
 */
export interface IRelationDefinition {
    type?: 'belongsTo' | 'hasMany' | 'hasOne' | string;
    entity?: string;
    foreignKey?: string;
    inverseRef?: boolean;
    isCollection?: boolean;
    readOnly?: boolean;
}

function cloneEntityValue<T>(value: T): T {
    if (value instanceof RallyEntity) {
        // An entity is a reference to another Rally object, not data to copy: a copy would
        // walk its datasource (and API key) into snapshots, toJSON() and write payloads.
        return value;
    }

    if (value instanceof Date) {
        // A Date has no own enumerable keys, so the generic object walk below
        // would turn it into {}.
        return new Date(value.getTime()) as T;
    }

    if (Array.isArray(value)) {
        return value.map(item => cloneEntityValue(item)) as T;
    }

    if (value && typeof value === 'object') {
        const cloned: Record<string, any> = {};
        for (const [key, nestedValue] of Object.entries(value as Record<string, any>)) {
            cloned[key] = cloneEntityValue(nestedValue);
        }
        return cloned as T;
    }

    return value;
}

const RELATION_IDENTITY_FIELDS = ['_ref', '_type', '_refObjectName', '_refObjectUUID', 'ObjectID'] as const;

/**
 * The reference fields of an entity used as a value (a relation, or a field of a write
 * payload): `_ref`, `_type`, `_refObjectName`, `_refObjectUUID` and `ObjectID`, never its
 * datasource. An entity loaded without a `_ref` gets one built from its model's entity type;
 * a base `RallyEntity`, which has none, gets no `_ref` and is written as `{ ObjectID }`.
 *
 * @param label Field name used in the error message.
 * @throws RallyValidationError When the entity has neither a valid `_ref` nor a positive `ObjectID`.
 * @internal
 */
export function toEntityReference(entity: RallyEntity, label: string): Record<string, any> {
    const reference: Record<string, any> = {};
    for (const field of RELATION_IDENTITY_FIELDS) {
        const fieldValue = entity._data[field];
        if (fieldValue !== undefined && fieldValue !== null && fieldValue !== '') {
            reference[field] = fieldValue;
        }
    }
    if (isRallyRef(toCanonicalRef(reference._ref))) {
        return reference;
    }
    delete reference._ref;
    if (!isPositiveObjectId(reference.ObjectID)) {
        throw new RallyValidationError(`${label} is an unsaved entity: it has no valid _ref or ObjectID`);
    }
    const entityType = normalizeEntityType((entity.constructor as typeof RallyEntity).entityType);
    const builtRef = entityType ? `/${entityType}/${reference.ObjectID}` : null;
    // A custom model whose type is not a valid ref segment keeps its ObjectID only.
    if (builtRef && isRallyRef(builtRef)) {
        reference._ref = builtRef;
    }
    return reference;
}

/**
 * Turn a value assigned to a relation property into plain reference data for _data.
 */
function toRelationData(relationName: string, value: any): any {
    if (Array.isArray(value)) {
        return value.map((item, index) => {
            if (Array.isArray(item)) {
                // A nested array would be dropped from the payload without notice.
                throw new RallyValidationError(`${relationName}[${index}] is an array: assign a flat array`);
            }
            return toRelationData(`${relationName}[${index}]`, item);
        });
    }

    if (value instanceof RallyEntity) {
        return toEntityReference(value, relationName);
    }

    if (value instanceof LazyLink) {
        // Only a link to a single object can be written. A collection link (`/defect/1/Tags`)
        // or an empty one would be dropped from the payload without notice.
        const linkRef = toCanonicalRef(value._ref);
        if (!isRallyRef(linkRef)) {
            throw new RallyValidationError(
                `Cannot assign a LazyLink without an object _ref to ${relationName}` +
                (value._ref ? ` (${value._ref}${linkRef ? ' is a collection: load it and assign its items' : ' is not a Rally object ref'})` : '')
            );
        }
        // Own enumerable data only, copied so later changes to the link do not reach _data;
        // class fields the link never received stay out.
        const reference: Record<string, any> = {};
        for (const [key, fieldValue] of Object.entries(value)) {
            if (fieldValue !== undefined) {
                reference[key] = cloneEntityValue(fieldValue);
            }
        }
        return reference;
    }

    return value;
}

/**
 * The canonical Rally ref held by a relation value (a ref string or an object with a `_ref`),
 * or `null` when it holds none, such as a tag name.
 */
function comparableRef(value: any): string | null {
    if (typeof value === 'string') {
        return toComparableRef(value);
    }
    if (value instanceof RallyEntity) {
        // The ref the entity is written with, built from its ObjectID when it has no _ref.
        try {
            const reference = toEntityReference(value, '');
            return typeof reference._ref === 'string' ? toComparableRef(reference._ref) : null;
        } catch {
            return null;
        }
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof value._ref === 'string') {
        return toComparableRef(value._ref);
    }
    return null;
}

/**
 * Whether two relation values point at the same Rally object (or, for arrays, the same
 * objects in the same order), ignoring absolute vs relative refs, query strings and case.
 */
function isSameReference(current: any, next: any, stringsAreRefs = true): boolean {
    if (Array.isArray(current) || Array.isArray(next)) {
        return Array.isArray(current) && Array.isArray(next)
            && current.length === next.length
            && current.every((item, index) => isSameReference(item, next[index], stringsAreRefs));
    }
    if (!stringsAreRefs && (typeof current === 'string' || typeof next === 'string')) {
        // In a collection a string is a name (a tag name), not a ref.
        return current === next;
    }
    const currentRef = comparableRef(current);
    return currentRef !== null && currentRef === comparableRef(next);
}

function entityValuesEqual(left: any, right: any): boolean {
    if (left === right) {
        return true;
    }

    if (left === null || right === null || left === undefined || right === undefined) {
        return left === right;
    }

    if (left instanceof Date || right instanceof Date) {
        if (!(left instanceof Date) || !(right instanceof Date)) {
            return false;
        }
        const leftTime = left.getTime();
        const rightTime = right.getTime();
        return leftTime === rightTime || (Number.isNaN(leftTime) && Number.isNaN(rightTime));
    }

    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
            return false;
        }

        for (let index = 0; index < left.length; index += 1) {
            if (!entityValuesEqual(left[index], right[index])) {
                return false;
            }
        }

        return true;
    }

    if (typeof left === 'object' && typeof right === 'object') {
        const leftKeys = Object.keys(left);
        const rightKeys = Object.keys(right);

        if (leftKeys.length !== rightKeys.length) {
            return false;
        }

        for (const key of leftKeys) {
            if (!Object.prototype.hasOwnProperty.call(right, key)) {
                return false;
            }

            if (!entityValuesEqual(left[key], right[key])) {
                return false;
            }
        }

        return true;
    }

    return false;
}

/**
 * Base class for all RallyORM entities.
 *
 * Instances wrap raw WSAPI payloads, expose dynamic field access through a
 * proxy, support validation based on static field definitions, and keep a clean
 * snapshot so repositories can persist only changed values.
 */
export class RallyEntity {
    /**
     * Entity type mapping to Rally API endpoint
     * @static
     */
    static entityType: string | null = null;

    /**
     * Field definitions for validation
     * @static
     */
    static fields: Record<string, IFieldDefinition> = {};

    /**
     * Relationship definitions
     * @static
     */
    static relations: Record<string, IRelationDefinition> = {};

    _data: IRallyEntityData;
    _context: IRallyEntityContext;
    _originalSnapshot: IRallyEntityData;
    _errors: string[];
    _loadedRelations: Set<string>;
    _relationCache: Map<string, any>;
    [key: string]: any;

    /**
     * Create an entity wrapper around raw Rally data.
     *
     * @param data Raw field payload returned by Rally or prepared for a write.
     * @param context Runtime services, typically including the owning datasource.
     */
    constructor(data: IRallyEntityData = {}, context: IRallyEntityContext = {}) {
        // Built from another entity, the new one copies its data rather than sharing it.
        this._data = cloneEntityValue(data instanceof RallyEntity ? data._data : data);
        this._context = context;
        this._applyFieldDefaults();
        // Create a snapshot for dirty checking
        this._originalSnapshot = cloneEntityValue(this._data);
        this._errors = [];
        this._loadedRelations = new Set();
        this._relationCache = new Map();

        this._setupRelationGetters();

        return new Proxy(this, {
            get(target: RallyEntity, prop: string | symbol, receiver: any) {
                if (prop in target || typeof prop === 'symbol') {
                    return Reflect.get(target, prop, receiver);
                }

                if (target._data && typeof prop === 'string' && prop in target._data) {
                    return target._data[prop];
                }

                return Reflect.get(target, prop, receiver);
            },
            set(target: RallyEntity, prop: string | symbol, value: any, receiver: any) {
                if (prop in target || typeof prop === 'symbol') {
                    return Reflect.set(target, prop, value, receiver);
                }
                if (target._data && typeof prop === 'string') {
                    target._data[prop] = value;
                    target._relationCache.delete(prop);
                    return true;
                }
                return Reflect.set(target, prop, value, receiver);
            }
        });
    }

    /**
     * Set up dynamic getters for defined relations
     * @private
     */
    _setupRelationGetters(): void {
        const relations = (this.constructor as typeof RallyEntity).relations || {};

        for (const [relationName, relationDefinition] of Object.entries(relations)) {
            // Only create getter if it doesn't already exist
            if (!Object.prototype.hasOwnProperty.call(this, relationName)) {
                Object.defineProperty(this, relationName, {
                    get() {
                        if (this._relationCache.has(relationName)) {
                            return this._relationCache.get(relationName);
                        }

                        const val = this._data[relationName];
                        // Detect if this is a lazy-loadable reference
                        if (val instanceof RallyEntity) {
                            return val;
                        }

                        if (val && val._ref && this._context && this._context.dataSource) {
                            const lazyLinkData = relationDefinition?.entity && !val._type
                                ? { ...val, _type: relationDefinition.entity }
                                : val;

                            return new LazyLink(lazyLinkData, this._context.dataSource);
                        }
                        return val;
                    },
                    set(value: any) {
                        // Keep _data plain: a loaded entity carries its datasource in
                        // _context, which must not end up in snapshots or write payloads.
                        // The instance itself stays readable through the relation cache.
                        // Assigning the reference the relation already holds (a.Owner = a.Owner
                        // through its LazyLink) changes nothing, and assigning back the committed
                        // reference restores it, so neither counts as a change.
                        const isEntityValue = value instanceof RallyEntity || value instanceof LazyLink;
                        const stringsAreRefs = relationDefinition?.isCollection !== true;
                        if (isSameReference(this._data[relationName], value, stringsAreRefs)) {
                            // Nothing changes. A value already loaded for this reference stays
                            // readable; otherwise the given entity or link becomes the readable one.
                            if (isEntityValue && !this._relationCache.has(relationName)) {
                                this._relationCache.set(relationName, value);
                            }
                            return;
                        }
                        // A collection takes an array and a single relation does not; Rally would
                        // reject or misread the other shape.
                        if (relationDefinition?.isCollection === true && !Array.isArray(value)) {
                            throw new RallyValidationError(`${relationName} is a collection: assign an array`);
                        }
                        if (relationDefinition?.isCollection === false && Array.isArray(value)) {
                            throw new RallyValidationError(`${relationName} holds a single object: assign one value, not an array`);
                        }
                        const next = toRelationData(relationName, value);
                        const original = this._originalSnapshot[relationName];
                        this._data[relationName] = isSameReference(original, next, stringsAreRefs)
                            ? cloneEntityValue(original)
                            : next;
                        if (isEntityValue) {
                            this._relationCache.set(relationName, value);
                        } else {
                            // A loaded value cached for the old reference no longer applies.
                            this._relationCache.delete(relationName);
                        }
                    },
                    enumerable: true,
                    configurable: true
                });
            }
        }
    }

    /**
     * Validate the current entity payload against the static field definitions.
     *
     * Only writable fields are checked. Fields marked `readOnly` are filled in by Rally and
     * stripped from every write, and Rally's metadata for them is not reliable enough to
     * validate against: required hidden fields such as `FormattedIDPrefix` are never returned,
     * and some values exceed their declared `MaxLength`.
     *
     * @returns `true` when no validation errors are found.
     */
    validate(): boolean {
        this._errors = [];
        const fields = (this.constructor as typeof RallyEntity).fields || {};
        const relations = (this.constructor as typeof RallyEntity).relations || {};

        for (const [fieldName, rules] of Object.entries(fields)) {
            if (rules.readOnly) {
                continue;
            }
            const value = this._data[fieldName];
            this._validateField(fieldName, value, rules, relations[fieldName]);
        }

        return this._errors.length === 0;
    }

    /**
     * Return the validation errors collected by the latest {@link validate} call.
     *
     * @returns A copy of the current validation error list.
     */
    getErrors(): string[] {
        return [...this._errors];
    }

    /**
     * Validate a single field
     * @private
     */
    _validateField(name: string, value: any, rules: IFieldDefinition, relation?: IRelationDefinition): void {
        if (rules.required && (value === undefined || (value === null && !rules.nullable) || value === '')) {
            this._errors.push(`${name} is required`);
        }

        const allowedValues = Array.isArray(rules.enum)
            ? rules.enum
            : Array.isArray(rules.values)
                ? rules.values
                : undefined;

        if (value === null && rules.nullable) {
            return;
        }

        if (value !== undefined && value !== null) {
            if (rules.type === 'number') {
                if (isNaN(value)) {
                    this._errors.push(`${name} must be a number`);
                } else {
                    if (rules.min !== undefined && value < rules.min) {
                        this._errors.push(`${name} must be >= ${rules.min}`);
                    }
                    if (rules.max !== undefined && value > rules.max) {
                        this._errors.push(`${name} must be <= ${rules.max}`);
                    }
                    if (rules.maxFractionalDigits !== undefined && rules.maxFractionalDigits >= 0) {
                        const fractionalPart = String(value).split('.')[1] ?? '';
                        if (fractionalPart.length > rules.maxFractionalDigits) {
                            this._errors.push(`${name} must have at most ${rules.maxFractionalDigits} decimal place${rules.maxFractionalDigits === 1 ? '' : 's'}`);
                        }
                    }
                }
            }

            if (rules.type === 'integer') {
                if (!Number.isInteger(value)) {
                    this._errors.push(`${name} must be an integer`);
                } else {
                    if (rules.min !== undefined && value < rules.min) {
                        this._errors.push(`${name} must be >= ${rules.min}`);
                    }
                    if (rules.max !== undefined && value > rules.max) {
                        this._errors.push(`${name} must be <= ${rules.max}`);
                    }
                }
            }

            if (rules.type === 'boolean' && typeof value !== 'boolean') {
                this._errors.push(`${name} must be a boolean`);
            }

            if (rules.type === 'string') {
                if (typeof value !== 'string') {
                    this._errors.push(`${name} must be a string`);
                } else {
                    if (rules.minLength !== undefined && value.length < rules.minLength) {
                        this._errors.push(`${name} must be at least ${rules.minLength} characters`);
                    }
                    if (rules.maxLength !== undefined && value.length > rules.maxLength) {
                        this._errors.push(`${name} must be at most ${rules.maxLength} characters`);
                    }
                }
            }

            if (rules.type === 'object') {
                if (typeof value !== 'object' || Array.isArray(value)) {
                    this._errors.push(`${name} must be an object`);
                }
            }

            if (rules.type === 'array' && !Array.isArray(value)) {
                this._errors.push(`${name} must be an array`);
            }

            if (allowedValues && !allowedValues.includes(value)) {
                this._errors.push(`${name} must be one of: ${allowedValues.join(', ')}`);
            }

            if (rules.type === 'ref' && !this._isRefLike(value)) {
                this._errors.push(`${name} must be a Rally reference`);
            }

            if (rules.type === 'collection' && !this._isCollectionLike(value)) {
                this._errors.push(`${name} must be a Rally collection or array`);
            }

            this._validateReferenceType(name, value, rules, relation);
        }
    }

    private _applyFieldDefaults(): void {
        const fields = (this.constructor as typeof RallyEntity).fields || {};

        for (const [fieldName, rules] of Object.entries(fields)) {
            if (this._data[fieldName] !== undefined || rules.default === undefined) {
                continue;
            }

            if (Array.isArray(rules.default)) {
                this._data[fieldName] = [...rules.default];
                continue;
            }

            if (rules.default && typeof rules.default === 'object') {
                this._data[fieldName] = { ...rules.default };
                continue;
            }

            this._data[fieldName] = rules.default;
        }
    }

    private _isRefLike(value: any): boolean {
        if (!value) {
            return false;
        }

        if (typeof value === 'string') {
            return getEntityTypeFromRef(value) !== null;
        }

        return typeof value === 'object' && (
            typeof value._ref === 'string'
            || value.ObjectID !== undefined
            || value._type !== undefined
        );
    }

    private _isCollectionLike(value: any): boolean {
        if (Array.isArray(value)) {
            return true;
        }

        return !!value
            && typeof value === 'object'
            && (
                typeof value._ref === 'string'
                || Array.isArray(value._tagsNameArray)
                || value.Count !== undefined
                || value.Results !== undefined
            );
    }

    private _validateReferenceType(name: string, value: any, rules: IFieldDefinition, relation?: IRelationDefinition): void {
        const expectedTypes = this._getExpectedReferenceTypes(rules, relation);
        if (expectedTypes.length === 0) {
            return;
        }

        if (Array.isArray(value)) {
            for (const item of value) {
                if (!this._matchesExpectedReferenceType(item, expectedTypes)) {
                    this._errors.push(`${name} must reference ${expectedTypes[0]}`);
                    return;
                }
            }

            return;
        }

        if (!this._matchesExpectedReferenceType(value, expectedTypes)) {
            this._errors.push(`${name} must reference ${expectedTypes[0]}`);
        }
    }

    private _getExpectedReferenceTypes(rules: IFieldDefinition, relation?: IRelationDefinition): string[] {
        const expectedTypes = new Set<string>();

        const fieldRefType = normalizeEntityType(rules.refType);
        if (fieldRefType) {
            expectedTypes.add(fieldRefType);
        }

        const relationEntityType = normalizeEntityType(relation?.entity);
        if (relationEntityType) {
            expectedTypes.add(relationEntityType);
        }

        return Array.from(expectedTypes);
    }

    private _matchesExpectedReferenceType(value: any, expectedTypes: string[]): boolean {
        const actualType = this._detectReferenceEntityType(value);
        if (!actualType) {
            return true;
        }

        return expectedTypes.some(expectedType => this._isCompatibleReferenceType(expectedType, actualType));
    }

    private _detectReferenceEntityType(value: any): string | null {
        if (!value) {
            return null;
        }

        if (typeof value === 'string') {
            return getEntityTypeFromRef(value);
        }

        const constructorEntityType = normalizeEntityType(value?.constructor?.entityType);
        if (constructorEntityType) {
            return constructorEntityType;
        }

        const rawEntityType = normalizeEntityType(value?._type);
        if (rawEntityType) {
            return rawEntityType;
        }

        if (typeof value?._ref === 'string') {
            return getEntityTypeFromRef(value._ref);
        }

        return null;
    }

    private _isCompatibleReferenceType(expectedType: string, actualType: string): boolean {
        if (expectedType === actualType) {
            return true;
        }

        const modelRegistry = this._context.dataSource?.getModelRegistry();
        if (!modelRegistry) {
            return false;
        }

        const expectedModel = modelRegistry[expectedType];
        const actualModel = modelRegistry[actualType];

        if (!expectedModel || !actualModel) {
            return false;
        }

        return actualModel === expectedModel || actualModel.prototype instanceof expectedModel;
    }

    /**
     * Serialize the entity into a cloned raw-data snapshot.
     *
     * @returns A deep clone of the entity payload suitable for persistence. Other entities it
     * holds (loaded relations, entities set on fields) are kept by reference, not cloned.
     */
    toJSON(): IRallyEntityData {
        return cloneEntityValue(this._data);
    }

    /**
     * Return only the fields changed since the last committed snapshot.
     *
     * @returns A partial payload containing only modified fields.
     */
    getChanges(): Partial<IRallyEntityData> {
        const changes: Partial<IRallyEntityData> = {};
        const currentKeys = Object.keys(this._data);
        const originalKeys = Object.keys(this._originalSnapshot);
        const allKeys = new Set([...currentKeys, ...originalKeys]);

        for (const key of allKeys) {
            const currentValue = this._data[key];
            const originalValue = this._originalSnapshot[key];

            if (!entityValuesEqual(currentValue, originalValue)) {
                changes[key] = cloneEntityValue(currentValue);
            }
        }
        return changes;
    }

    /**
     * Mark the current entity state as clean for future dirty tracking.
     */
    commit(): void {
        this._originalSnapshot = cloneEntityValue(this._data);
    }

    /**
     * Read a Rally custom field value from the entity payload.
     *
     * @param fieldName Custom field name, typically prefixed with `c_`.
     * @returns The stored field value, if present.
     */
    getCustomField<T = any>(fieldName: string): T | undefined {
        return this._data[fieldName] as T;
    }

    /**
     * Set a single Rally custom field value.
     *
     * @param fieldName Custom field name, typically prefixed with `c_`.
     * @param value Value to assign to the custom field.
     */
    setCustomField<T = any>(fieldName: string, value: T): void {
        this._data[fieldName] = value;
        this._relationCache.delete(fieldName);
    }

    /**
     * Check whether a custom field currently has a non-null value.
     *
     * @param fieldName Custom field name to inspect.
     * @returns `true` when the field exists and is not `null` or `undefined`.
     */
    hasCustomField(fieldName: string): boolean {
        const value = this._data[fieldName];
        return value !== undefined && value !== null;
    }

    /**
     * List all custom field names currently stored on the entity.
     *
     * @returns Custom field names whose keys begin with `c_`.
     */
    listCustomFields(): string[] {
        return Object.keys(this._data).filter(key => key.startsWith('c_'));
    }

    /**
     * Return every custom field and its current value.
     *
     * @returns A shallow map of custom field names to values.
     */
    getCustomFields(): Record<string, any> {
        const customFields: Record<string, any> = {};
        for (const key of this.listCustomFields()) {
            customFields[key] = this._data[key];
        }
        return customFields;
    }

    /**
     * Set multiple custom fields in a single call.
     *
     * @param fields Map of custom field names to values.
     */
    setCustomFields(fields: Record<string, any>): void {
        for (const [key, value] of Object.entries(fields)) {
            this._data[key] = value;
            this._relationCache.delete(key);
        }
    }
}

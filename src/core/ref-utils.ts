/**
 * Shared helpers for parsing and normalizing Rally WSAPI references.
 *
 * These utilities keep reference handling consistent across repositories,
 * relationship loading, lazy links, and direct client operations.
 */

/**
 * Remove the "/slm/webservice/{version}" prefix from a path-like string.
 */
export function stripWsapiPrefix(path: string | null | undefined): string | null | undefined {
    if (!path || typeof path !== 'string') { return path; }
    const idx = path.indexOf('/slm/webservice/');
    if (idx >= 0) {
        const after = path.slice(idx + '/slm/webservice/'.length);
        const slash = after.indexOf('/');
        if (slash >= 0) {
            return after.slice(slash).replace(/\/\/+/, '/');
        }
    }
    return path;
}

/**
 * Convert an absolute WSAPI reference to a relative path.
 *
 * For example, `https://host/slm/webservice/v2.0/hierarchicalrequirement/123`
 * becomes `/hierarchicalrequirement/123`.
 */
export function toRelativeRef(ref: string | null | undefined, baseUrl: string = ''): string | null | undefined {
    if (!ref || typeof ref !== 'string') { return ref; }
    if (ref.startsWith('/')) { return ref; }

    try {
        const url = new URL(ref);
        const relative = stripWsapiPrefix(url.pathname);
        if (relative && relative.startsWith('/')) { return relative; }
    } catch {}

    if (baseUrl && ref.startsWith(baseUrl)) {
        const tail = ref.slice(baseUrl.length);
        return tail.startsWith('/') ? tail : `/${tail}`;
    }

    const stripped = stripWsapiPrefix(ref);
    return stripped && stripped.startsWith('/') ? stripped : ref;
}

/**
 * Normalize a Rally entity type or ref-type name for comparisons and registry lookup.
 * Preserves slash-delimited hierarchy segments such as portfolioitem/feature.
 */
export function normalizeEntityType(type: string | null | undefined): string | null {
    if (!type || typeof type !== 'string') { return null; }

    const normalized = type.trim().replace(/^\/+/, '').toLowerCase();
    return normalized || null;
}

/**
 * Check whether a string is a Rally reference path or URL.
 */
export function isRallyRef(ref: string | null | undefined): boolean {
    if (!ref || typeof ref !== 'string') { return false; }

    const relative = toRelativeRef(ref);
    return typeof relative === 'string'
        && /^\/[a-z0-9]+(?:\/[a-z0-9]+)*\/\d+$/i.test(relative);
}

/**
 * Convert a relative ref to an absolute ref using the provided base URL.
 */
export function toAbsoluteRef(rel: string | null | undefined, baseUrl: string): string | null | undefined {
    if (!rel || typeof rel !== 'string') { return rel; }
    if (!rel.startsWith('/')) { return rel; }
    if (!baseUrl) { return rel; }
    return `${baseUrl}${rel}`;
}

/**
 * Extract the ObjectID from a Rally reference.
 */
export function extractObjectIdFromRef(ref: string | null | undefined): string | null {
    const r = toRelativeRef(ref);
    if (!r) return null;
    const match = r.match(/\/(\d+)$/);
    return match ? match[1] : null;
}

/**
 * Extract the entity type from a Rally reference.
 */
export function getEntityTypeFromRef(ref: string | null | undefined): string | null {
    const r = toRelativeRef(ref);
    if (!r) return null;
    const match = r.match(/^\/([a-zA-Z0-9]+(?:\/[a-zA-Z0-9]+)*)\/\d+$/);
    return match ? normalizeEntityType(match[1]) : null;
}

/**
 * Whether a value is a Rally ObjectID: a positive integer, as a number or a string of digits.
 */
export function isPositiveObjectId(value: unknown): boolean {
    return (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
        || (typeof value === 'string' && /^[1-9]\d*$/.test(value));
}

/**
 * The canonical form of an object ref (`/type/123`) or a collection ref (`/type/123/Tasks`):
 * relative, without host, WSAPI prefix (in any letter case), query string or trailing slash,
 * with the letter case it was given in. `null` when the value is not such a ref, for example
 * a tag name.
 */
export function toCanonicalRef(ref: string | null | undefined): string | null {
    if (!ref || typeof ref !== 'string') { return null; }
    let path = ref.trim();
    if (path.startsWith('//')) {
        // Protocol-relative URL: what follows the slashes is a host, not a type.
        path = `http:${path}`;
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
        try {
            path = new URL(path).pathname;
        } catch {
            return null;
        }
    }
    path = path.split(/[?#]/)[0];
    // Anything else must be a relative ref: text before it (`see /tag/5`) is not a ref.
    if (!path.startsWith('/')) { return null; }
    const prefix = '/slm/webservice/';
    const prefixAt = path.toLowerCase().indexOf(prefix);
    if (prefixAt >= 0) {
        const afterPrefix = path.slice(prefixAt + prefix.length);
        const versionEnd = afterPrefix.indexOf('/');
        if (versionEnd < 0) { return null; }
        path = afterPrefix.slice(versionEnd);
    }
    path = path.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    return /^\/[a-z0-9]+(?:\/[a-z0-9]+)*\/\d+(?:\/[a-z0-9]+)?$/i.test(path) ? path : null;
}

/**
 * {@link toCanonicalRef} in lower case, for comparing refs: Rally refs ignore letter case.
 */
export function toComparableRef(ref: string | null | undefined): string | null {
    return toCanonicalRef(ref)?.toLowerCase() ?? null;
}

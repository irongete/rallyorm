import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { RallyClient } from '../../../src/core/rally-client.js';
import { RallyOperationError } from '../../../src/core/errors.js';
import { createMockFetch } from '../../setup/test-helpers.js';

async function withEnv<T>(values: Record<string, string | undefined>, callback: () => Promise<T> | T): Promise<T> {
    const originalValues = new Map<string, string | undefined>();

    for (const [key, value] of Object.entries(values)) {
        originalValues.set(key, process.env[key]);

        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }

    try {
        return await callback();
    } finally {
        for (const [key, value] of originalValues.entries()) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    }
}

async function withGlobalFetch<T>(value: typeof globalThis.fetch | undefined, callback: () => Promise<T> | T): Promise<T> {
    const originalFetch = globalThis.fetch;

    try {
        Object.defineProperty(globalThis, 'fetch', {
            configurable: true,
            writable: true,
            value
        });

        return await callback();
    } finally {
        Object.defineProperty(globalThis, 'fetch', {
            configurable: true,
            writable: true,
            value: originalFetch
        });
    }
}

async function expectAsyncError(fn: () => Promise<unknown>, pattern: RegExp): Promise<void> {
    try {
        await fn();
        expect.fail('Expected async function to throw');
    } catch (error: any) {
        expect(String(error?.message ?? error)).to.match(pattern);
    }
}

function loadPackageVersion(): string {
    const candidatePaths = [
        new URL('../../../package.json', import.meta.url),
        new URL('../../../../package.json', import.meta.url)
    ];

    for (const candidatePath of candidatePaths) {
        try {
            const packageJson = JSON.parse(readFileSync(candidatePath, 'utf8')) as { version?: string };
            if (typeof packageJson.version === 'string') {
                return packageJson.version;
            }
        } catch {}
    }

    throw new Error('Could not load package.json version for RallyClient tests');
}

const packageVersion = loadPackageVersion();

describe('RallyClient', function () {
    this.timeout(5000);

    describe('Constructor', () => {
        it('should require apiKey', () => {
            expect(() => new RallyClient({} as any)).to.throw('apiKey is required');
        });

        it('should accept valid configuration', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            expect(client).to.be.instanceOf(RallyClient);
        });

        it('should set default values', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            expect(client.baseUrl).to.include('rally1.rallydev.com');
            expect(client.timeoutMs).to.be.at.least(1000);
            expect(client.retries).to.be.at.least(0);
        });

        it('should reject invalid authMode', () => {
            expect(() => new RallyClient({
                apiKey: 'test-key',
                authMode: 'invalid' as any
            })).to.throw('authMode');
        });

        it('should fail fast when no fetch implementation is available', async () => {
            await withGlobalFetch(undefined, () => {
                expect(() => new RallyClient({
                    apiKey: 'test-key'
                })).to.throw('fetch is not available in this runtime');
            });
        });

        it('should still accept an explicit fetch implementation when global fetch is unavailable', async () => {
            await withGlobalFetch(undefined, () => {
                const client = new RallyClient({
                    apiKey: 'test-key',
                    fetch: createMockFetch({})
                });

                expect(client).to.be.instanceOf(RallyClient);
            });
        });

        it('should set a User-Agent header with the package version', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            expect((client as any).defaultHeaders['User-Agent']).to.equal(`RallyORM/${packageVersion}`);
        });

        it('should honor RALLY_MAX_CONCURRENT_REQUESTS when queueOptions.concurrency is not set', async () => {
            await withEnv({
                RALLY_MAX_CONCURRENT_REQUESTS: '3'
            }, () => {
                const client = new RallyClient({
                    apiKey: 'test-key',
                    fetch: createMockFetch({})
                });

                expect((client as any).queue.concurrency).to.equal(3);
            });
        });

        it('should let queueOptions.concurrency override RALLY_MAX_CONCURRENT_REQUESTS', async () => {
            await withEnv({
                RALLY_MAX_CONCURRENT_REQUESTS: '3'
            }, () => {
                const client = new RallyClient({
                    apiKey: 'test-key',
                    fetch: createMockFetch({}),
                    queueOptions: { concurrency: 7 }
                });

                expect((client as any).queue.concurrency).to.equal(7);
            });
        });

        it('should reject invalid RALLY_MAX_CONCURRENT_REQUESTS values', async () => {
            await withEnv({
                RALLY_MAX_CONCURRENT_REQUESTS: '0'
            }, () => {
                expect(() => new RallyClient({
                    apiKey: 'test-key',
                    fetch: createMockFetch({})
                })).to.throw('RALLY_MAX_CONCURRENT_REQUESTS');
            });
        });
    });

    describe('Write Permissions', () => {
        it('should default to read-only for write operations', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            const perms = client.getWritePermissions();
            expect(perms.allowCreate).to.equal(false);
            expect(perms.allowUpdate).to.equal(false);
            expect(perms.allowDelete).to.equal(false);
        });

        it('should allow enabling write operations', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({}),
                allowCreate: true,
                allowUpdate: true,
                allowDelete: true
            });
            const perms = client.getWritePermissions();
            expect(perms.allowCreate).to.equal(true);
            expect(perms.allowUpdate).to.equal(true);
            expect(perms.allowDelete).to.equal(true);
        });

        it('should block all writes when readOnly is true', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({}),
                readOnly: true,
                allowCreate: true,
                allowUpdate: true
            });
            const perms = client.getWritePermissions();
            expect(perms.readOnly).to.equal(true);
            expect(perms.allowCreate).to.equal(false);
            expect(perms.allowUpdate).to.equal(false);
        });

        it('should honor global write enablement from environment variables', async () => {
            await withEnv({
                RALLY_ALLOW_WRITE: 'true',
                RALLY_READ_ONLY: undefined,
                RALLY_ALLOW_CREATE: undefined,
                RALLY_ALLOW_UPDATE: undefined,
                RALLY_ALLOW_DELETE: undefined
            }, () => {
                const client = new RallyClient({
                    apiKey: 'test-key',
                    fetch: createMockFetch({})
                });

                expect(client.getWritePermissions()).to.deep.equal({
                    readOnly: false,
                    allowCreate: true,
                    allowUpdate: true,
                    allowDelete: true
                });
            });
        });

        it('should let environment read-only override explicit write flags', async () => {
            await withEnv({
                RALLY_READ_ONLY: '1',
                RALLY_ALLOW_WRITE: undefined,
                RALLY_ALLOW_CREATE: undefined,
                RALLY_ALLOW_UPDATE: undefined,
                RALLY_ALLOW_DELETE: undefined
            }, () => {
                const client = new RallyClient({
                    apiKey: 'test-key',
                    fetch: createMockFetch({}),
                    allowCreate: true,
                    allowUpdate: true,
                    allowDelete: true
                });

                expect(client.getWritePermissions()).to.deep.equal({
                    readOnly: true,
                    allowCreate: false,
                    allowUpdate: false,
                    allowDelete: false
                });
            });
        });
    });

    describe('URL Building', () => {
        it('should build correct entity URLs', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            expect((client as any)._url('defect')).to.include('/defect');
            expect((client as any)._url('hierarchicalrequirement')).to.include('/hierarchicalrequirement');
        });

        it('should include workspace in params when configured', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                workspace: 'W12345',
                fetch: createMockFetch({})
            });
            const params = (client as any)._params({ foo: 'bar' });
            expect(params.workspace).to.equal('W12345');
            expect(params.foo).to.equal('bar');
        });

        it('should use the zsessionid header when that auth mode is configured', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                authMode: 'zsessionid',
                fetch: createMockFetch({})
            });

            expect((client as any).defaultHeaders).to.not.have.property('Authorization');
            expect((client as any).defaultHeaders.zsessionid).to.equal('test-key');
        });

        it('should attach the sticky session cookie captured from a previous response', async () => {
            let requestCount = 0;

            const client = new RallyClient({
                apiKey: 'test-key',
                logLevel: 'silent',
                fetch: async (_url, init) => {
                    requestCount += 1;

                    if (requestCount === 2) {
                        expect((init?.headers as Record<string, string>)?.Cookie).to.equal('JSESSIONID=sticky123');
                    }

                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        headers: {
                            get: () => null,
                            getSetCookie: () => requestCount === 1 ? ['JSESSIONID=sticky123; Path=/; HttpOnly'] : []
                        },
                        text: async () => JSON.stringify({ QueryResult: { Results: [] } })
                    } as unknown as Response;
                }
            });

            await client.query('defect');
            await client.query('defect');
        });
    });

    describe('Operations', () => {
        it('should reject writes when create permission is missing', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            await expectAsyncError(
                () => client.create('defect', { Name: 'Blocked' }),
                /CREATE operation for defect not allowed/
            );
        });

        it('should reject writes when update permission is missing', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            await expectAsyncError(
                () => client.update('defect', 123, { Name: 'Blocked' }),
                /UPDATE operation for defect not allowed/
            );
        });

        it('should reject writes when delete permission is missing', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            await expectAsyncError(
                () => client.delete('defect', 123),
                /DELETE operation for defect not allowed/
            );
        });

        it('should throw when create returns operation errors', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                allowCreate: true,
                fetch: createMockFetch({
                    '/defect/create': {
                        CreateResult: {
                            Errors: ['Validation failed'],
                            Warnings: []
                        }
                    }
                })
            });

            await expectAsyncError(
                () => client.create('defect', { Name: 'Broken' }),
                /Rally create failed for defect: Validation failed/
            );
        });

        it('should throw when delete returns operation errors', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                allowDelete: true,
                fetch: createMockFetch({
                    '/defect/123': {
                        OperationResult: {
                            Errors: ['Delete denied'],
                            Warnings: []
                        }
                    }
                })
            });

            await expectAsyncError(
                () => client.delete('defect', 123),
                /Rally delete failed for defect 123: Delete denied/
            );
        });

        it('should throw when update response explicitly reports failure even without errors', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                allowUpdate: true,
                fetch: createMockFetch({
                    '/defect/create': {
                        OperationResult: {
                            Success: false,
                            Errors: [],
                            Warnings: []
                        }
                    }
                })
            });

            await expectAsyncError(
                () => client.update('defect', 123, { Name: 'Broken' }),
                /response did not confirm success/
            );
        });

        it('should throw when create response is ambiguous and does not include an entity payload', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                allowCreate: true,
                fetch: createMockFetch({
                    '/defect/create.js': {
                        CreateResult: {
                            Warnings: []
                        }
                    }
                })
            });

            await expectAsyncError(
                () => client.create('defect', { Name: 'Broken' }),
                /response did not confirm success/
            );
        });

        it('should treat root entity payload responses as successful writes', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                allowUpdate: true,
                fetch: createMockFetch({
                    '/defect/123': {
                        defect: {
                            ObjectID: 123,
                            Name: 'Updated'
                        }
                    }
                })
            });

            const updated = await client.update('defect', 123, { Name: 'Updated' });
            expect(updated).to.deep.equal({ ObjectID: 123, Name: 'Updated' });
        });

        it('should treat delete envelopes without explicit errors as successful deletes', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                allowDelete: true,
                fetch: createMockFetch({
                    '/defect/123': {
                        DeleteResult: {
                            Warnings: []
                        }
                    }
                })
            });

            const deleted = await client.delete('defect', 123);
            expect(deleted).to.equal(true);
        });

        it('should throw when delete response is ambiguous and does not confirm success', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                allowDelete: true,
                fetch: createMockFetch({
                    '/defect/123': {
                        Warnings: []
                    }
                })
            });

            await expectAsyncError(
                () => client.delete('defect', 123),
                /response did not confirm success/
            );
        });
    });

    describe('Paging Validation', () => {
        it('should reject invalid start values for query', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            await expectAsyncError(
                () => client.query('defect', { start: 0 }),
                /start must be an integer >= 1/
            );
        });

        it('should reject non-positive pagesize values for queryAll', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            await expectAsyncError(
                () => client.queryAll('defect', { pagesize: 0 }),
                /pagesize must be an integer >= 1/
            );
        });

        it('should reject invalid pagesize values for queryCollection', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            await expectAsyncError(
                () => client.queryCollection('/defect/123/tasks', { pagesize: -1 }),
                /pagesize must be an integer >= 1/
            );
        });

        it('should short-circuit queryAll when maxResults is zero', async () => {
            let fetchCalls = 0;
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async () => {
                    fetchCalls += 1;
                    throw new Error('fetch should not be called');
                }
            });

            const results = await client.queryAll('defect', { maxResults: 0 });

            expect(results).to.deep.equal([]);
            expect(fetchCalls).to.equal(0);
        });

        it('should paginate queryCollectionAll until all results are fetched', async () => {
            const seenStarts: number[] = [];

            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async (url) => {
                    const parsedUrl = new URL(String(url));
                    const start = Number(parsedUrl.searchParams.get('start') || '1');
                    seenStarts.push(start);

                    const pages: Record<number, any[]> = {
                        1: [{ ObjectID: 1 }, { ObjectID: 2 }],
                        3: [{ ObjectID: 3 }, { ObjectID: 4 }],
                        5: [{ ObjectID: 5 }]
                    };

                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({
                            QueryResult: {
                                Results: pages[start] || [],
                                TotalResultCount: 5
                            }
                        })
                    } as unknown as Response;
                }
            });

            const results = await client.queryCollectionAll<{ ObjectID: number }>('/project/1/TeamMembers', {
                pagesize: 2
            });

            expect(results.map(result => result.ObjectID)).to.deep.equal([1, 2, 3, 4, 5]);
            expect(seenStarts).to.deep.equal([1, 3, 5]);
        });
    });

    describe('Response Parsing', () => {
        it('should throw instead of returning an empty page when Rally rejects the query', async () => {
            let calls = 0;
            const client = new RallyClient({
                apiKey: 'test-key',
                logLevel: 'silent',
                retries: 2,
                retryDelayMs: 1,
                fetch: async (url: RequestInfo | URL) => {
                    calls++;
                    return createMockFetch({
                        '/defect': {
                            QueryResult: {
                                Errors: ['Could not parse: Error parsing expression -- expected ")" but saw "OR" instead.'],
                                Warnings: [],
                                TotalResultCount: 0,
                                Results: []
                            }
                        }
                    })(url);
                }
            });

            for (const run of [() => client.query('defect', { query: '(A = 1)' }), () => client.queryAll('defect'), () => client.queryCount('defect')]) {
                try {
                    await run();
                    expect.fail('Expected the rejected query to throw');
                } catch (error: any) {
                    expect(error).to.be.instanceOf(RallyOperationError);
                    expect(error.rallyErrors[0]).to.match(/Could not parse/);
                }
            }
            // A parse error is deterministic, so it must not be retried.
            expect(calls).to.equal(3);
        });

        it('should extract entity from CreateResult', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            const response = { CreateResult: { Object: { ObjectID: 123 } } };
            const entity = (client as any)._extractEntityFromResponse(response, 'defect');
            expect(entity.ObjectID).to.equal(123);
        });

        it('should extract entity from OperationResult', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            const response = { OperationResult: { Object: { ObjectID: 456 } } };
            const entity = (client as any)._extractEntityFromResponse(response, 'defect');
            expect(entity.ObjectID).to.equal(456);
        });

        it('should accept a Rally ref in place of an ObjectID in get()', async () => {
            const urls: string[] = [];
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async (url: RequestInfo | URL) => {
                    urls.push(String(url).replace(/\?.*$/, ''));
                    return createMockFetch({ '/defect/123': { Defect: { ObjectID: 123, Name: 'Defect' } } })(url);
                }
            });

            await client.get('defect', '/defect/123');
            await client.get('defect', 'https://rally1.rallydev.com/slm/webservice/v2.0/defect/123');
            await client.get('defect', 123);

            expect(urls).to.deep.equal([
                'https://rally1.rallydev.com/slm/webservice/v2.0/defect/123',
                'https://rally1.rallydev.com/slm/webservice/v2.0/defect/123',
                'https://rally1.rallydev.com/slm/webservice/v2.0/defect/123'
            ]);
        });

        it('should extract entity from WSAPI get responses using case-insensitive entity keys', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            const response = { HierarchicalRequirement: { ObjectID: 789, Name: 'Story' } };
            const entity = (client as any)._extractEntityFromResponse(response, 'hierarchicalrequirement');
            expect(entity.ObjectID).to.equal(789);
            expect(entity.Name).to.equal('Story');
        });

        it('should detect concurrency conflicts', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            expect((client as any)._isConcurrencyConflict(['Concurrency conflict'])).to.equal(true);
            expect((client as any)._isConcurrencyConflict(['Modified since read'])).to.equal(true);
            expect((client as any)._isConcurrencyConflict(['Some other error'])).to.equal(false);
        });

        it('should query collection refs through their WSAPI endpoint', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({
                    '/project/1/TeamMembers': {
                        QueryResult: {
                            Results: [{ ObjectID: 7, DisplayName: 'Ada Lovelace' }],
                            TotalResultCount: 1
                        }
                    }
                })
            });

            const results = await client.queryCollection('/project/1/TeamMembers', {
                fetch: 'ObjectID,DisplayName'
            });

            expect(results).to.have.length(1);
            expect(results[0]).to.include({ ObjectID: 7, DisplayName: 'Ada Lovelace' });
        });

        it('should reject invalid collection refs', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            await expectAsyncError(
                () => client.queryCollection('' as any),
                /Collection reference is required and must be a string/
            );
        });

        it('should surface malformed JSON responses as retryable errors', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                retries: 0,
                fetch: async () => ({
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => '{invalid json'
                } as unknown as Response)
            });

            await expectAsyncError(
                () => client.query('defect'),
                /Invalid JSON response/
            );
        });
    });

    describe('Pagination', () => {
        it('should fetch all pages when queryAll TotalResultCount exceeds first page', async () => {
            const fetchedStarts: number[] = [];

            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async (url) => {
                    const start = Number(new URL(String(url)).searchParams.get('start') || '1');
                    fetchedStarts.push(start);
                    const items = start === 1
                        ? [{ ObjectID: 1 }, { ObjectID: 2 }]
                        : [{ ObjectID: 3 }, { ObjectID: 4 }];

                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({
                            QueryResult: { Results: items, TotalResultCount: 4 }
                        })
                    } as unknown as Response;
                }
            });

            const results = await client.queryAll('defect', { pagesize: 2 });

            expect(results).to.have.length(4);
            expect(fetchedStarts).to.include(1);
            expect(fetchedStarts).to.include(3);
        });

        it('should cap queryAll results at maxResults even when more exist', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async () => ({
                    ok: true, status: 200, statusText: 'OK',
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => JSON.stringify({
                        QueryResult: {
                            Results: [{ ObjectID: 1 }, { ObjectID: 2 }, { ObjectID: 3 }],
                            TotalResultCount: 100
                        }
                    })
                } as unknown as Response)
            });

            const results = await client.queryAll('defect', { maxResults: 2 });

            expect(results).to.have.length(2);
        });

        it('should return empty array from queryAll when first page has no QueryResult', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async () => ({
                    ok: true, status: 200, statusText: 'OK',
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => JSON.stringify({})
                } as unknown as Response)
            });

            const results = await client.queryAll('defect');

            expect(results).to.deep.equal([]);
        });
    });

    describe('Resilience', () => {
        it('should retry and succeed after a 5xx server error', async () => {
            let callCount = 0;

            const client = new RallyClient({
                apiKey: 'test-key',
                retries: 1,
                retryDelayMs: 10,
                fetch: async () => {
                    callCount += 1;
                    if (callCount === 1) {
                        return {
                            ok: false, status: 503, statusText: 'Service Unavailable',
                            headers: { get: () => null, getSetCookie: () => [] },
                            text: async () => ''
                        } as unknown as Response;
                    }

                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({
                            QueryResult: { Results: [{ ObjectID: 1 }], TotalResultCount: 1 }
                        })
                    } as unknown as Response;
                }
            });

            const results = await client.query('defect');

            expect(results).to.have.length(1);
            expect(callCount).to.equal(2);
        });

        it('should retry create on concurrency conflict and succeed on second attempt', async () => {
            let callCount = 0;

            const client = new RallyClient({
                apiKey: 'test-key',
                allowCreate: true,
                retries: 1,
                retryDelayMs: 10,
                fetch: async () => {
                    callCount += 1;
                    if (callCount === 1) {
                        return {
                            ok: true, status: 200, statusText: 'OK',
                            headers: { get: () => null, getSetCookie: () => [] },
                            text: async () => JSON.stringify({
                                CreateResult: {
                                    Errors: ['Concurrency conflict: object has been modified since being read'],
                                    Warnings: []
                                }
                            })
                        } as unknown as Response;
                    }

                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({
                            CreateResult: {
                                Object: { ObjectID: 999, Name: 'Created' },
                                Errors: [],
                                Warnings: []
                            }
                        })
                    } as unknown as Response;
                }
            });

            const result = await client.create<{ ObjectID: number }>('defect', { Name: 'Test' });

            expect(result.ObjectID).to.equal(999);
            expect(callCount).to.equal(2);
        });

        it('should expose getRelationshipLoaderOptions values from config', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({}),
                relationshipLoaderOptions: { maxDepth: 3, maxCacheEntries: 100 }
            });

            const opts = client.getRelationshipLoaderOptions();

            expect(opts.maxDepth).to.equal(3);
            expect(opts.maxCacheEntries).to.equal(100);
        });

        it('should return empty object from getRelationshipLoaderOptions when no options configured', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            const opts = client.getRelationshipLoaderOptions();

            expect(opts).to.deep.equal({});
        });

        it('should replace the logger via setLogger', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            const messages: string[] = [];
            const customLogger = {
                debug: () => {},
                info: () => {},
                warn: (msg: string) => { messages.push(`warn:${msg}`); },
                error: (msg: string) => { messages.push(`error:${msg}`); }
            };

            client.setLogger(customLogger);
            client.logger.warn('hello from warn');
            client.logger.error('hello from error');

            expect(messages).to.include('warn:hello from warn');
            expect(messages).to.include('error:hello from error');
        });

        it('should reject loggers that do not implement info()', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });

            expect(() => {
                client.setLogger({
                    debug: () => {},
                    warn: () => {},
                    error: () => {}
                } as any);
            }).to.throw('logger must implement IRallyLogger');
        });

        it('should rebuild the built-in console logger via setLogLevel', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                logLevel: 'silent',
                fetch: createMockFetch({})
            });

            // At 'silent' level the logger should be a no-op
            const originalLogger = client.logger;
            client.setLogLevel('warn');
            // The logger instance is replaced, not the same reference
            expect(client.logger).to.not.equal(originalLogger);
        });

        it('should not replace a custom logger when setLogLevel is called', () => {
            const customLogger = {
                debug: () => {},
                info: () => {},
                warn: () => {},
                error: () => {}
            };

            const client = new RallyClient({
                apiKey: 'test-key',
                logLevel: 'silent',
                logger: customLogger,
                fetch: createMockFetch({})
            });

            client.setLogLevel('debug');

            expect(client.logger).to.equal(customLogger);
        });

        it('should retry and succeed after a 409 conflict response', async () => {
            let callCount = 0;

            const client = new RallyClient({
                apiKey: 'test-key',
                retries: 1,
                retryDelayMs: 10,
                fetch: async () => {
                    callCount += 1;
                    if (callCount === 1) {
                        return {
                            ok: false, status: 409, statusText: 'Conflict',
                            headers: { get: () => null, getSetCookie: () => [] },
                            text: async () => ''
                        } as unknown as Response;
                    }

                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({
                            QueryResult: { Results: [{ ObjectID: 1 }], TotalResultCount: 1 }
                        })
                    } as unknown as Response;
                }
            });

            const results = await client.query('defect');

            expect(results).to.have.length(1);
            expect(callCount).to.equal(2);
        });
    });

    describe('Additional Coverage', () => {
        it('should return empty object when the response body is empty', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async () => ({
                    ok: true, status: 200, statusText: 'OK',
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => ''
                } as unknown as Response)
            });

            const results = await client.query('defect');
            expect(results).to.deep.equal([]);
        });

        it('should throw a non-retryable error for HTTP 4xx responses', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                retries: 2,
                retryDelayMs: 10,
                fetch: async () => ({
                    ok: false, status: 403, statusText: 'Forbidden',
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => 'Not authorized'
                } as unknown as Response)
            });

            await expectAsyncError(() => client.query('defect'), /403/);
        });

        it('should retry after HTTP 429 using the Retry-After header delay', async () => {
            let callCount = 0;
            const client = new RallyClient({
                apiKey: 'test-key',
                retries: 1,
                retryDelayMs: 100,
                fetch: async () => {
                    callCount += 1;
                    if (callCount === 1) {
                        return {
                            ok: false, status: 429, statusText: 'Too Many Requests',
                            headers: { get: (name: string) => name === 'retry-after' ? '0' : null, getSetCookie: () => [] },
                            text: async () => ''
                        } as unknown as Response;
                    }
                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({ QueryResult: { Results: [], TotalResultCount: 0 } })
                    } as unknown as Response;
                }
            });

            const results = await client.query('defect');
            expect(results).to.deep.equal([]);
            expect(callCount).to.equal(2);
        });

        it('should retry after HTTP 429 using retryDelayMs when Retry-After header is absent', async () => {
            let callCount = 0;
            const client = new RallyClient({
                apiKey: 'test-key',
                retries: 1,
                retryDelayMs: 1,
                fetch: async () => {
                    callCount += 1;
                    if (callCount === 1) {
                        return {
                            ok: false, status: 429, statusText: 'Too Many Requests',
                            headers: { get: () => null, getSetCookie: () => [] },
                            text: async () => ''
                        } as unknown as Response;
                    }
                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({ QueryResult: { Results: [], TotalResultCount: 0 } })
                    } as unknown as Response;
                }
            });

            const results = await client.query('defect');
            expect(results).to.deep.equal([]);
            expect(callCount).to.equal(2);
        });

        it('should extract entity from a root Object key in the response', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            const response = { Object: { ObjectID: 777, Name: 'DirectObject' } };
            const entity = (client as any)._extractEntityFromResponse(response, 'defect') as Record<string, unknown>;
            expect(entity.ObjectID).to.equal(777);
        });

        it('should return false from _isConcurrencyConflict when errors is null', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            expect((client as any)._isConcurrencyConflict(null)).to.equal(false);
        });

        it('should return false from _isConcurrencyConflict when errors is an empty array', () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({})
            });
            expect((client as any)._isConcurrencyConflict([])).to.equal(false);
        });

        it('should use a custom start offset when queryAll start is greater than 1', async () => {
            const capturedUrls: string[] = [];
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async (url) => {
                    capturedUrls.push(String(url));
                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({
                            QueryResult: { Results: [{ ObjectID: 1 }], TotalResultCount: 51 }
                        })
                    } as unknown as Response;
                }
            });

            await client.queryAll('defect', { start: 51, pagesize: 200 });

            expect(capturedUrls[0]).to.include('start=51');
        });

        it('should warn and stop pagination early when the operation deadline has passed', async () => {
            const warnings: string[] = [];
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: createMockFetch({}),
                logger: {
                    debug: () => {},
                    info: () => {},
                    warn: (msg: string) => { warnings.push(msg); },
                    error: () => {}
                }
            });

            const pastDeadline = Date.now() - 1000;
            const results: unknown[] = await (client as any)._paginateResults(
                [{ ObjectID: 1 }],
                100,
                1,
                1,
                undefined,
                pastDeadline,
                async () => [{ ObjectID: 2 }],
                'test context'
            );

            expect(results).to.deep.equal([{ ObjectID: 1 }]);
            expect(warnings.some(w => w.includes('timeout reached'))).to.equal(true);
        });

        it('should omit workspace from params when workspace is not configured', async () => {
            const capturedUrls: string[] = [];
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async (url) => {
                    capturedUrls.push(String(url));
                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify({
                            QueryResult: { Results: [], TotalResultCount: 0 }
                        })
                    } as unknown as Response;
                }
            });

            await client.query('defect');

            expect(capturedUrls[0]).to.not.include('workspace');
        });

        it('should log a warning when a create operation succeeds but returns warnings', async () => {
            const warnMessages: string[] = [];
            const client = new RallyClient({
                apiKey: 'test-key',
                allowCreate: true,
                logger: {
                    debug: () => {},
                    info: () => {},
                    warn: (...args: any[]) => { warnMessages.push(String(args[0])); },
                    error: () => {}
                },
                fetch: createMockFetch({
                    'defect/create': {
                        CreateResult: {
                            Object: { ObjectID: 123, Name: 'Created' },
                            Errors: [],
                            Warnings: ['Field deprecated, use NewField instead']
                        }
                    }
                })
            });

            const result = await client.create<{ ObjectID: number }>('defect', { Name: 'Test' });

            expect(result.ObjectID).to.equal(123);
            expect(warnMessages.some(msg => msg.toLowerCase().includes('warning'))).to.equal(true);
        });

        it('should enable only create when RALLY_ALLOW_CREATE=true is set individually', async () => {
            await withEnv({
                RALLY_ALLOW_CREATE: 'true',
                RALLY_ALLOW_WRITE: undefined,
                RALLY_READ_ONLY: undefined,
                RALLY_ALLOW_UPDATE: undefined,
                RALLY_ALLOW_DELETE: undefined
            }, () => {
                const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
                const perms = client.getWritePermissions();

                expect(perms.allowCreate).to.equal(true);
                expect(perms.allowUpdate).to.equal(false);
                expect(perms.allowDelete).to.equal(false);
            });
        });

        it('should enable only update when RALLY_ALLOW_UPDATE=1 is set individually', async () => {
            await withEnv({
                RALLY_ALLOW_UPDATE: '1',
                RALLY_ALLOW_WRITE: undefined,
                RALLY_READ_ONLY: undefined,
                RALLY_ALLOW_CREATE: undefined,
                RALLY_ALLOW_DELETE: undefined
            }, () => {
                const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
                const perms = client.getWritePermissions();

                expect(perms.allowCreate).to.equal(false);
                expect(perms.allowUpdate).to.equal(true);
                expect(perms.allowDelete).to.equal(false);
            });
        });

        it('should enable only delete when RALLY_ALLOW_DELETE=true is set individually', async () => {
            await withEnv({
                RALLY_ALLOW_DELETE: 'true',
                RALLY_ALLOW_WRITE: undefined,
                RALLY_READ_ONLY: undefined,
                RALLY_ALLOW_CREATE: undefined,
                RALLY_ALLOW_UPDATE: undefined
            }, () => {
                const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
                const perms = client.getWritePermissions();

                expect(perms.allowCreate).to.equal(false);
                expect(perms.allowUpdate).to.equal(false);
                expect(perms.allowDelete).to.equal(true);
            });
        });

        it('should throw when query is called with a non-string type', async () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            await expectAsyncError(() => client.query(null as any), /entity type/i);
        });

        it('should throw when queryAll is called with a non-string type', async () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            await expectAsyncError(() => client.queryAll(null as any), /entity type/i);
        });

        it('should respect the timeoutMs option in queryAll', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async () => ({
                    ok: true, status: 200, statusText: 'OK',
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => JSON.stringify({
                        QueryResult: { Results: [{ ObjectID: 1 }], TotalResultCount: 1 }
                    })
                } as unknown as Response)
            });
            const results = await client.queryAll('defect', { timeoutMs: 30000 });
            expect(results).to.have.length(1);
        });

        it('should default TotalResultCount to 0 and Results to [] when absent from QueryResult', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                fetch: async () => ({
                    ok: true, status: 200, statusText: 'OK',
                    headers: { get: () => null, getSetCookie: () => [] },
                    text: async () => JSON.stringify({ QueryResult: {} })
                } as unknown as Response)
            });
            const results = await client.queryAll('defect');
            expect(results).to.deep.equal([]);
        });

        it('should throw when queryCollectionAll is called with a non-string ref', async () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            await expectAsyncError(() => client.queryCollectionAll(null as any), /collection ref/i);
        });
    });

    describe('3.3 Branch Coverage', () => {
        it('should retry and succeed after a logical concurrency conflict in OperationResult', async () => {
            let callCount = 0;
            const client = new RallyClient({
                apiKey: 'test-key',
                allowCreate: true,
                concurrencyRetries: 1,
                retryDelayMs: 10,
                fetch: async () => {
                    callCount += 1;
                    const body = callCount === 1
                        ? { CreateResult: { Errors: ['Concurrency conflict detected'], Warnings: [] } }
                        : { CreateResult: { Object: { ObjectID: 99, Name: 'Retry' }, Errors: [], Warnings: [] } };
                    return {
                        ok: true, status: 200, statusText: 'OK',
                        headers: { get: () => null, getSetCookie: () => [] },
                        text: async () => JSON.stringify(body)
                    } as unknown as Response;
                }
            });

            const result = await client.create<{ ObjectID: number }>('defect', { Name: 'Test' });
            expect(result.ObjectID).to.equal(99);
            expect(callCount).to.equal(2);
        });

        it('should throw RallyNetworkError when fetch throws with "fetch" in the error message', async () => {
            const client = new RallyClient({
                apiKey: 'test-key',
                retries: 0,
                fetch: async () => { throw new Error('Failed to fetch: ECONNREFUSED'); }
            });

            try {
                await client.query('defect');
                expect.fail('Expected to throw');
            } catch (error: any) {
                expect(error.code).to.equal('NETWORK_ERROR');
                expect(error.message).to.include('fetch');
            }
        });

        it('should extract entity from response when entity key matches via lastEntitySegment for slash types', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            // For a type 'portfolioitem/feature', key 'feature' is the lastEntitySegment
            const response = { feature: { ObjectID: 55, Name: 'Feature55' } };
            const entity = (client as any)._extractEntityFromResponse(response, 'portfolioitem/feature') as Record<string, unknown>;
            expect(entity.ObjectID).to.equal(55);
        });

        it('should resolve success=false when success flag is explicitly false in OperationResult', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            const result = (client as any)._resolveOperationSuccess(
                'update', 'defect', {}, { Success: false }, null
            );
            expect(result).to.equal(false);
        });

        it('should resolve success=true when success flag is explicitly true in OperationResult', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            const result = (client as any)._resolveOperationSuccess(
                'update', 'defect', {}, { Success: true }, null
            );
            expect(result).to.equal(true);
        });

        it('should enable all write ops when RALLY_ALLOW_WRITE env var is set', async () => {
            await withEnv({
                RALLY_ALLOW_WRITE: 'true',
                RALLY_READ_ONLY: undefined,
                RALLY_ALLOW_CREATE: undefined,
                RALLY_ALLOW_UPDATE: undefined,
                RALLY_ALLOW_DELETE: undefined
            }, () => {
                const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
                const perms = client.getWritePermissions();

                expect(perms.allowCreate).to.equal(true);
                expect(perms.allowUpdate).to.equal(true);
                expect(perms.allowDelete).to.equal(true);
            });
        });

        it('should throw RallyValidationError when setLogger receives a non-IRallyLogger', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            expect(() => client.setLogger(null as any)).to.throw(/logger must implement IRallyLogger/);
            expect(() => client.setLogger({ debug: () => {}, warn: () => {} } as any)).to.throw(/logger must implement IRallyLogger/);
        });

        it('should replace the fetch function via setFetch and use it for subsequent requests', async () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });

            const results: unknown[] = [];
            client.setFetch(async () => ({
                ok: true, status: 200, statusText: 'OK',
                headers: { get: () => null, getSetCookie: () => [] },
                text: async () => JSON.stringify({ QueryResult: { Results: [{ ObjectID: 777 }], TotalResultCount: 1 } })
            } as unknown as Response));

            const data = await client.query('defect');
            results.push(...data);

            expect(results).to.have.length(1);
            expect((results[0] as any).ObjectID).to.equal(777);
        });

        it('should throw RallyValidationError when setFetch receives a non-function', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            expect(() => client.setFetch(null as any)).to.throw(/fetch must be a function/);
            expect(() => (client as any).fetch = 42).to.throw(/fetch must be a function/);
        });

        it('should return true from _isConcurrencyConflict when errors contain a concurrency pattern', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            expect((client as any)._isConcurrencyConflict(['Concurrency conflict detected'])).to.equal(true);
            expect((client as any)._isConcurrencyConflict(['Modified since read'])).to.equal(true);
            expect((client as any)._isConcurrencyConflict(['Unrelated error'])).to.equal(false);
        });

        it('should return correct cookie pair from _getCookiePair with semicolon-delimited Set-Cookie value', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            const pair = (client as any)._getCookiePair('JSESSIONID=abc123; Path=/; HttpOnly');
            expect(pair).to.equal('JSESSIONID=abc123');
        });

        it('should return the full string from _getCookiePair when there is no semicolon', () => {
            const client = new RallyClient({ apiKey: 'test-key', fetch: createMockFetch({}) });
            const pair = (client as any)._getCookiePair('JSESSIONID=noseми');
            expect(pair).to.equal('JSESSIONID=noseми');
        });
    });
});

describe('RallyClient regressions', function () {
    this.timeout(5000);

    const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
        new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json', ...headers }
        });
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

    // Explicit, so a RALLY_MAX_CONCURRENT_REQUESTS=1 loaded from a local .env cannot make
    // the pages run one at a time and hide the ordering problem.
    const queueOptions = { concurrency: 4 };

    /** Serves `total` rows (ObjectID = position) and delays the page at `slowStart`. */
    const pagedFetch = (total: number, slowStart: number) => async (url: string | URL | Request) => {
        const params = new URL(String(url)).searchParams;
        const start = Number(params.get('start'));
        const size = Number(params.get('pagesize'));
        const count = Math.max(0, Math.min(size, total - start + 1));
        if (start === slowStart) {
            await sleep(40);
        }
        return jsonResponse({
            QueryResult: {
                TotalResultCount: total,
                Results: Array.from({ length: count }, (_, i) => ({ ObjectID: start + i }))
            }
        });
    };

    describe('pagination order', () => {
        it('queryAll keeps server order when a later page resolves first', async () => {
            const client = new RallyClient({ apiKey: 'k', logLevel: 'silent', queueOptions, fetch: pagedFetch(6, 3) });

            const results = await client.queryAll<{ ObjectID: number }>('defect', { pagesize: 2 });

            expect(results.map(r => r.ObjectID)).to.deep.equal([1, 2, 3, 4, 5, 6]);
        });

        it('never reports more progress than maxResults', async () => {
            const progress: number[] = [];
            const client = new RallyClient({
                apiKey: 'k',
                logLevel: 'silent',
                queueOptions,
                fetch: pagedFetch(10, 3),
                onProgress: event => progress.push(event.current)
            });

            await client.queryAll('defect', { pagesize: 2, maxResults: 5 });

            expect(progress.at(-1)).to.equal(5);
            expect(Math.max(...progress)).to.equal(5);
        });

        it('queryAll with maxResults returns the first rows, not the first to arrive', async () => {
            const client = new RallyClient({ apiKey: 'k', logLevel: 'silent', queueOptions, fetch: pagedFetch(10, 3) });

            const results = await client.queryAll<{ ObjectID: number }>('defect', { pagesize: 2, maxResults: 5 });

            expect(results.map(r => r.ObjectID)).to.deep.equal([1, 2, 3, 4, 5]);
        });

        it('queryCollectionAll keeps server order when a later page resolves first', async () => {
            const client = new RallyClient({ apiKey: 'k', logLevel: 'silent', queueOptions, fetch: pagedFetch(6, 3) });

            const results = await client.queryCollectionAll<{ ObjectID: number }>('/defect/1/Tasks', { pagesize: 2 });

            expect(results.map(r => r.ObjectID)).to.deep.equal([1, 2, 3, 4, 5, 6]);
        });

        it('still reports progress for every page', async () => {
            const progress: number[] = [];
            const client = new RallyClient({
                apiKey: 'k',
                logLevel: 'silent',
                queueOptions,
                fetch: pagedFetch(6, 3),
                onProgress: event => progress.push(event.current)
            });

            await client.queryAll('defect', { pagesize: 2 });

            expect(progress).to.have.length(3);
            expect(progress.at(-1)).to.equal(6);
            expect(Math.max(...progress)).to.equal(6);
            expect(progress).to.deep.equal([...progress].sort((a, b) => a - b));
        });
    });

    describe('write retries', () => {
        const countingClient = (respond: (call: number) => Response | Promise<Response>, options: Record<string, unknown> = {}) => {
            const state = { calls: 0 };
            const client = new RallyClient({
                apiKey: 'k',
                logLevel: 'silent',
                allowCreate: true,
                allowUpdate: true,
                allowDelete: true,
                readOnly: false,
                retries: 2,
                retryDelayMs: 100,
                fetch: async () => {
                    state.calls += 1;
                    return respond(state.calls);
                },
                ...options
            });
            return { client, state };
        };
        const created = () => jsonResponse({ CreateResult: { Object: { ObjectID: 7 }, Errors: [], Warnings: [] } });

        it('sends a create rejected with 400 once', async () => {
            const { client, state } = countingClient(() => new Response('bad', { status: 400 }));

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.statusCode).to.equal(400)
            );
            expect(state.calls).to.equal(1);
        });

        it('does not repeat a create after a 5xx, which Rally may already have applied', async () => {
            const { client, state } = countingClient(() => new Response('down', { status: 503 }));

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.statusCode).to.equal(503)
            );
            expect(state.calls).to.equal(1);
        });

        it('does not repeat a create that timed out', async () => {
            // The fetch rejects the way an aborted request does, so the test does not wait
            // for timeoutMs (clamped to at least 1000 ms by the client).
            const { client, state } = countingClient(() => {
                throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
            });

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.name).to.equal('RallyTimeoutError')
            );
            expect(state.calls).to.equal(1);
        });

        it('retries a create whose connection could not be opened', async () => {
            const { client, state } = countingClient(call => {
                if (call === 1) {
                    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
                }
                return created();
            });

            const result = await client.create<{ ObjectID: number }>('defect', { Name: 'x' });

            expect(result.ObjectID).to.equal(7);
            expect(state.calls).to.equal(2);
        });

        for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']) {
            it(`retries a create that failed with ${code} before connecting`, async () => {
                const { client, state } = countingClient(call => {
                    if (call === 1) {
                        throw new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
                    }
                    return created();
                });

                await client.create('defect', { Name: 'x' });

                expect(state.calls).to.equal(2);
            });
        }

        it('retries a create when a custom fetch puts the connect error code on the error itself', async () => {
            const { client, state } = countingClient(call => {
                if (call === 1) {
                    // node-fetch style: no "fetch" in the message, code on the error.
                    throw Object.assign(new Error('request to https://rally failed, reason: connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
                }
                return created();
            });

            await client.create('defect', { Name: 'x' });

            expect(state.calls).to.equal(2);
        });

        it('does not repeat a create answered with invalid JSON', async () => {
            const { client, state } = countingClient(() => new Response('<html>', { status: 200 }));

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.name).to.equal('RallyNetworkError')
            );
            expect(state.calls).to.equal(1);
        });

        it('does not send a create whose payload cannot be serialized', async () => {
            const { client, state } = countingClient(() => created());
            const payload: Record<string, unknown> = { Name: 'x' };
            payload.self = payload;

            await client.create('defect', payload).then(
                () => expect.fail('create should fail'),
                (error: unknown) => expect(error).to.be.instanceOf(TypeError)
            );
            expect(state.calls).to.equal(0);
        });

        const connectError = (code: string, message = `connect ${code}`) => Object.assign(new Error(message), { code });

        const customFetchConnectFailures: Array<[string, () => unknown]> = [
            ['an Error mentioning fetch with the code on itself', () => connectError('ECONNREFUSED', 'fetch to rally failed: connect ECONNREFUSED')],
            ['an Error mentioning timeout with a connect-timeout code', () => connectError('UND_ERR_CONNECT_TIMEOUT', 'Connect timeout reached')],
            ['a TypeError with the code on itself', () => Object.assign(new TypeError('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
            ['an AggregateError whose attempts all failed before connecting', () => new TypeError('fetch failed', {
                cause: Object.assign(new AggregateError([connectError('ENETUNREACH'), connectError('ECONNREFUSED')]), { code: 'ENETUNREACH' })
            })]
        ];
        for (const [description, makeError] of customFetchConnectFailures) {
            it(`retries a create when fetch throws ${description}`, async () => {
                const { client, state } = countingClient(call => {
                    if (call === 1) {
                        throw makeError();
                    }
                    return created();
                });

                await client.create('defect', { Name: 'x' });

                expect(state.calls).to.equal(2);
            });
        }

        it('does not repeat a create that timed out at the socket level (ETIMEDOUT)', async () => {
            // ETIMEDOUT can come after the request was sent, so it is not a connect-phase code.
            const { client, state } = countingClient(() => {
                throw new TypeError('fetch failed', { cause: connectError('ETIMEDOUT') });
            });

            await client.create('defect', { Name: 'x' }).catch(() => undefined);

            expect(state.calls).to.equal(1);
        });

        it('does not treat an empty AggregateError as a connect-phase failure', async () => {
            const { client, state } = countingClient(() => {
                throw new TypeError('fetch failed', { cause: new AggregateError([]) });
            });

            await client.create('defect', { Name: 'x' }).catch(() => undefined);

            expect(state.calls).to.equal(1);
        });

        it('follows the cause chain five levels down, and no further', async () => {
            const nested = (levels: number) => {
                let error: Error = connectError('ECONNREFUSED');
                for (let level = 0; level < levels; level += 1) {
                    error = new Error(`wrapper ${level}`, { cause: error });
                }
                return error;
            };

            for (const [levels, calls] of [[5, 2], [6, 1]] as const) {
                const { client, state } = countingClient(call => {
                    if (call === 1) {
                        throw nested(levels);
                    }
                    return created();
                });

                await client.create('defect', { Name: 'x' }).catch(() => undefined);

                expect(state.calls, `${levels} levels`).to.equal(calls);
            }
        });

        it('follows the cause chain from a timeout wrapper and through nested AggregateErrors', async () => {
            const chain = (levels: number, leaf: Error) => {
                let error = leaf;
                for (let level = 0; level < levels; level += 1) {
                    error = new Error(`wrapper ${level}`, { cause: error });
                }
                return error;
            };
            const nestedAggregates = (levels: number) => {
                let error: Error = connectError('ECONNREFUSED');
                for (let level = 0; level < levels; level += 1) {
                    error = new AggregateError([error]);
                }
                return error;
            };

            for (const [makeError, calls, label] of [
                // Five levels below the error fetch rejected with: retried only if the depth is
                // counted from that error, not from the RallyTimeoutError wrapping it.
                [() => Object.assign(chain(5, connectError('ECONNREFUSED')), { message: 'socket timeout' }), 2, 'timeout wrapper'],
                [() => new TypeError('fetch failed', { cause: nestedAggregates(4) }), 2, '4 nested AggregateErrors'],
                [() => new TypeError('fetch failed', { cause: nestedAggregates(6) }), 1, '6 nested AggregateErrors']
            ] as const) {
                const { client, state } = countingClient(call => {
                    if (call === 1) {
                        throw makeError();
                    }
                    return created();
                });

                await client.create('defect', { Name: 'x' }).catch(() => undefined);

                expect(state.calls, label).to.equal(calls);
            }
        });

        it('does not retry a create on errors that only look like refusals', async () => {
            for (const [makeError, errorName] of [
                [() => Object.assign(new Error('conflict'), { statusCode: 409 }), 'Error'],
                [() => new Error('fetch failed', { cause: null }), 'RallyNetworkError']
            ] as const) {
                const { client, state } = countingClient(() => { throw makeError(); });

                await client.create('defect', { Name: 'x' }).then(
                    () => expect.fail('create should fail'),
                    (error: any) => expect(error.name).to.equal(errorName)
                );

                expect(state.calls).to.equal(1);
            }
        });

        it('maps a fetch error mentioning a timeout to RallyTimeoutError', async () => {
            const { client } = countingClient(() => { throw new Error('Connect timeout'); });

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.name).to.equal('RallyTimeoutError')
            );
        });

        it('sends no body and no content type on reads', async () => {
            const seen: RequestInit[] = [];
            const client = new RallyClient({
                apiKey: 'k',
                logLevel: 'silent',
                fetch: async (_url: any, init?: RequestInit) => {
                    seen.push(init ?? {});
                    return jsonResponse({ QueryResult: { TotalResultCount: 0, Results: [] } });
                }
            });

            await client.query('defect');

            expect(seen[0].body).to.equal(undefined);
            expect((seen[0].headers as Record<string, string>)['Content-Type']).to.equal(undefined);
        });

        it('describes a non-Error rejection carrying a connect code, and retries it', async () => {
            const { client, state } = countingClient(call => {
                if (call === 1) {
                    throw { code: 'ECONNREFUSED' };
                }
                return created();
            });
            const messages: string[] = [];
            client.setLogger({ debug() {}, info() {}, error() {}, warn: (...args: unknown[]) => messages.push(args.join(' ')) });

            await client.create('defect', { Name: 'x' });

            expect(state.calls).to.equal(2);
            expect(messages.join(' | ')).to.include('Network error - ECONNREFUSED');
        });

        it('names the error code when a network error has an empty message', async () => {
            const { client } = countingClient(() => {
                throw Object.assign(new Error(''), { code: 'EAI_AGAIN' });
            }, { retries: 0 });

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.message).to.equal('Network error - EAI_AGAIN')
            );
        });

        it('sends JSON bodies with a JSON content type', async () => {
            const contentTypes: Array<string | undefined> = [];
            const client = new RallyClient({
                apiKey: 'k',
                logLevel: 'silent',
                allowCreate: true,
                readOnly: false,
                fetch: async (_url: any, init?: RequestInit) => {
                    contentTypes.push((init?.headers as Record<string, string>)['Content-Type']);
                    return created();
                }
            });

            await client.create('defect', { Name: 'x' });

            expect(contentTypes).to.deep.equal(['application/json']);
        });

        it('keeps p-retry handling for a fetch that rejects with something other than an Error', async () => {
            const warnings: string[] = [];
            const { client, state } = countingClient(() => {
                throw 'boom';
            }, { logger: { debug() {}, info() {}, error() {}, warn: (...args: unknown[]) => warnings.push(args.join(' ')) } });

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.message).to.include('Non-error was thrown')
            );
            expect(state.calls).to.equal(1);
            expect(warnings.filter(w => w.includes('was not retried'))).to.deep.equal([]);
        });

        it('does not repeat a create when one of several attempts reached the server', async () => {
            const { client, state } = countingClient(() => {
                throw new TypeError('fetch failed', {
                    cause: Object.assign(new AggregateError([connectError('ECONNREFUSED'), connectError('ECONNRESET')]), { code: 'ECONNREFUSED' })
                });
            });

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.name).to.equal('RallyNetworkError')
            );
            expect(state.calls).to.equal(1);
        });

        describe('"not retried" warning', () => {
            const warningClient = (respond: (call: number) => Response, retries: number) => {
                const warnings: string[] = [];
                const { client, state } = countingClient(respond, {
                    retries,
                    logger: { debug() {}, info() {}, error() {}, warn: (...args: unknown[]) => warnings.push(args.join(' ')) }
                });
                const notRetried = () => warnings.filter(w => w.includes('was not retried'));
                return { client, state, notRetried };
            };

            it('is logged once when a sent create fails with a 5xx', async () => {
                const { client, notRetried } = warningClient(() => new Response('down', { status: 503 }), 2);

                await client.create('defect', { Name: 'x' }).catch(() => undefined);

                expect(notRetried()).to.have.length(1);
            });

            it('is logged with a single retry left', async () => {
                const { client, notRetried } = warningClient(() => new Response('down', { status: 503 }), 1);

                await client.create('defect', { Name: 'x' }).catch(() => undefined);

                expect(notRetried()).to.have.length(1);
            });

            it('is not logged when retries are disabled', async () => {
                const { client, notRetried } = warningClient(() => new Response('down', { status: 503 }), 0);

                await client.create('defect', { Name: 'x' }).catch(() => undefined);

                expect(notRetried()).to.have.length(0);
            });

            it('is not logged when the create failed before fetch was called', async () => {
                const { client, state, notRetried } = warningClient(() => created(), 2);
                const payload: Record<string, unknown> = { Name: 'x' };
                payload.self = payload;

                await client.create('defect', payload).catch(() => undefined);

                expect(state.calls).to.equal(0);
                expect(notRetried()).to.have.length(0);
            });

            it('is not logged when the last attempt fails, and names the type', async () => {
                const { client, notRetried } = warningClient(call => {
                    if (call < 3) {
                        throw new TypeError('fetch failed', { cause: connectError('ECONNREFUSED') });
                    }
                    return new Response('down', { status: 500 });
                }, 2);

                await client.create('defect', { Name: 'x' }).catch(() => undefined);
                expect(notRetried()).to.have.length(0);

                const second = warningClient(() => new Response('down', { status: 500 }), 2);
                await second.client.create('defect', { Name: 'x' }).catch(() => undefined);
                expect(second.notRetried()).to.deep.equal([
                    'create defect was not retried: Rally may already have applied it. Check before repeating it.'
                ]);
            });

            it('is logged for a TypeError that p-retry counts as a network error', async () => {
                const { client, state, notRetried } = warningClient(() => {
                    throw new TypeError('Network request failed');
                }, 2);

                await client.create('defect', { Name: 'x' }).catch(() => undefined);

                expect(state.calls).to.equal(1);
                expect(notRetried()).to.have.length(1);
            });

            it('is not logged for a TypeError raised while building the request', async () => {
                const { client, state, notRetried } = warningClient(() => {
                    throw new TypeError('Headers.append: invalid header value');
                }, 2);

                await client.create('defect', { Name: 'x' }).catch(() => undefined);

                expect(state.calls).to.equal(1);
                expect(notRetried()).to.deep.equal([]);
            });

            it('is not logged for failures that are retried', async () => {
                for (const failure of [
                    () => new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }),
                    () => new Response('conflict', { status: 409 }),
                    () => { throw new TypeError('fetch failed', { cause: connectError('ECONNREFUSED') }); }
                ]) {
                    const { client, notRetried } = warningClient(call => call === 1 ? failure() : created(), 2);

                    await client.create('defect', { Name: 'x' });

                    expect(notRetried()).to.have.length(0);
                }
            });
        });

        it('does not repeat a create whose connection broke after opening (UND_ERR_SOCKET)', async () => {
            const { client, state } = countingClient(() => {
                throw new TypeError('fetch failed', { cause: connectError('UND_ERR_SOCKET', 'other side closed') });
            });

            await client.create('defect', { Name: 'x' }).catch(() => undefined);

            expect(state.calls).to.equal(1);
        });

        it('does not repeat a create whose connection was reset', async () => {
            const { client, state } = countingClient(() => {
                throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
            });

            await client.create('defect', { Name: 'x' }).then(
                () => expect.fail('create should fail'),
                (error: any) => expect(error.name).to.equal('RallyNetworkError')
            );
            expect(state.calls).to.equal(1);
        });

        it('still retries a create that Rally rate-limited with 429', async () => {
            const { client, state } = countingClient(call => call === 1
                ? new Response('slow down', { status: 429, headers: { 'retry-after': '0' } })
                : created());

            const result = await client.create<{ ObjectID: number }>('defect', { Name: 'x' });

            expect(result.ObjectID).to.equal(7);
            expect(state.calls).to.equal(2);
        });

        it('still retries a create that Rally refused with 409', async () => {
            // concurrencyRetries: 0, so only the transport layer can retry it.
            const { client, state } = countingClient(call => call === 1
                ? new Response('conflict', { status: 409 })
                : created(), { concurrencyRetries: 0 });

            const result = await client.create<{ ObjectID: number }>('defect', { Name: 'x' });

            expect(result.ObjectID).to.equal(7);
            expect(state.calls).to.equal(2);
        });

        it('keeps retrying an HTTP 409 on update under concurrencyRetries', async () => {
            const { client, state } = countingClient(call => call === 1
                ? new Response('conflict', { status: 409 })
                : jsonResponse({ OperationResult: { Object: { ObjectID: 1 }, Errors: [], Warnings: [] } }),
            { retries: 0, concurrencyRetries: 3 });

            await client.update('defect', 1, { Name: 'x' });

            expect(state.calls).to.equal(2);
        });

        it('retries an update on a concurrency conflict reported in OperationResult', async () => {
            const { client, state } = countingClient(call => jsonResponse({
                OperationResult: call === 1
                    ? { Errors: ['Concurrency conflict: object has been modified since being read'], Warnings: [] }
                    : { Object: { ObjectID: 1 }, Errors: [], Warnings: [] }
            }));

            await client.update('defect', 1, { Name: 'x' });

            expect(state.calls).to.equal(2);
        });

        it('sends an update rejected with 400 once and returns the original error', async () => {
            const { client, state } = countingClient(() => new Response('bad', { status: 400 }));

            await client.update('defect', 1, { Name: 'x' }).then(
                () => expect.fail('update should fail'),
                (error: any) => {
                    expect(error.name).to.equal('RallyNetworkError');
                    expect(error.statusCode).to.equal(400);
                }
            );
            expect(state.calls).to.equal(1);
        });

        it('sends a valid Date as its ISO string', async () => {
            const bodies: unknown[] = [];
            const client = new RallyClient({
                apiKey: 'k',
                logLevel: 'silent',
                allowCreate: true,
                readOnly: false,
                fetch: async (_url: any, init?: RequestInit) => {
                    bodies.push(JSON.parse(String(init?.body)));
                    return created();
                }
            });

            await client.create('defect', { c_Due: new Date(0) });

            expect(bodies).to.deep.equal([{ defect: { c_Due: '1970-01-01T00:00:00.000Z' } }]);
        });

        it('fails at once on an invalid Date, without retries or warnings', async () => {
            const warnings: string[] = [];
            const { client, state } = countingClient(() => created(), {
                logger: { debug() {}, info() {}, error() {}, warn: (...args: unknown[]) => warnings.push(args.join(' ')) }
            });

            for (const operation of [
                () => client.update('defect', 1, { TargetDate: new Date('bad') }),
                () => client.create('defect', { TargetDate: new Date('bad') })
            ]) {
                await operation().catch(() => undefined);
            }

            expect(state.calls).to.equal(0);
            expect(warnings.filter(w => /Request failed|not retried|Logical retry/.test(w))).to.deep.equal([]);
        });

        it('refuses to send an invalid Date, which JSON would turn into null', async () => {
            const { client, state } = countingClient(() => created());

            for (const [operation, path] of [
                [() => client.create('defect', { Name: 'x', TargetDate: new Date('bad') }), 'defect.TargetDate'],
                [() => client.update('defect', 1, { c_Log: [{ at: new Date('bad') }] }), 'defect.c_Log[0].at'],
                [() => client.update('defect', 1, { '': { at: new Date('bad') } }), 'defect..at']
            ] as const) {
                await operation().then(
                    () => expect.fail('operation should fail'),
                    (error: any) => {
                        expect(error.name).to.equal('RallyValidationError');
                        expect(error.message).to.equal(`${path} is an invalid Date`);
                    }
                );
            }
            expect(state.calls).to.equal(0);
        });

        it('gives the caller the very error object the request failed with', async () => {
            const sentinel = new Error('custom transport failure');
            const { client } = countingClient(() => { throw sentinel; });

            for (const operation of [
                () => client.create('defect', { Name: 'x' }),
                () => client.update('defect', 1, { Name: 'x' }),
                () => client.delete('defect', 1)
            ]) {
                await operation().then(
                    () => expect.fail('operation should fail'),
                    (error: unknown) => expect(error).to.equal(sentinel)
                );
            }
        });

        it('retries a delete after a 5xx only at the transport layer', async () => {
            const { client, state } = countingClient(() => new Response('down', { status: 503 }), { concurrencyRetries: 2 });

            await client.delete('defect', 1).then(
                () => expect.fail('delete should fail'),
                (error: any) => expect(error.statusCode).to.equal(503)
            );
            expect(state.calls).to.equal(3);
        });

        it('retries an update after a 5xx only at the transport layer', async () => {
            const { client, state } = countingClient(() => new Response('down', { status: 503 }), { concurrencyRetries: 2 });

            await client.update('defect', 1, { Name: 'x' }).then(
                () => expect.fail('update should fail'),
                (error: any) => expect(error.statusCode).to.equal(503)
            );
            // retries + 1 transport attempts, not multiplied by the concurrency retries.
            expect(state.calls).to.equal(3);
        });
    });
});

import { expect } from 'chai';
import { RallyRepository } from '../../../src/core/rally-repository.js';
import { LazyLink } from '../../../src/core/lazy-link.js';
import { RallyValidationError } from '../../../src/core/errors.js';
import { RallyEntity } from '../../../src/models/base-entity.js';
import { createMockClient } from '../../setup/test-helpers.js';
import { RallyDataSource } from '../../../src/core/rally-datasource.js';
import { Defect } from '../../../src/models/core/defect.js';
import { User } from '../../../src/models/core/user.js';
import { Tag } from '../../../src/models/core/tag.js';
import { Task } from '../../../src/models/core/task.js';
import { HierarchicalRequirement } from '../../../src/models/core/hierarchical-requirement.js';
import { RelationshipLoader } from '../../../src/core/relationship-loader.js';
import { mockDefect } from '../../setup/fixtures.js';
import { rallyQueryParseError } from '../../setup/rally-query-grammar.js';

describe('RallyRepository', function () {
    this.timeout(5000);

    describe('Constructor', () => {
        it('should require entityType', () => {
            expect(() => new RallyRepository(undefined as any, createMockClient())).to.throw('Entity type is required');
        });

        it('should require valid client', () => {
            expect(() => new RallyRepository('defect', undefined as any)).to.throw('Rally client is required');
        });

        it('should accept valid configuration', () => {
            const client = createMockClient();
            const repo = new RallyRepository('defect', client);
            expect(repo.entityType).to.equal('defect');
        });
    });

    describe('Query Builder', () => {
        let repo: any;

        beforeEach(() => {
            repo = new RallyRepository('defect', createMockClient());
        });

        it('should build simple equality condition', () => {
            const query = repo._buildQuery({ Name: 'Test' });
            expect(query).to.include('(Name = "Test")');
        });

        it('should build $contains condition', () => {
            const query = repo._buildQuery({ Name: { $contains: 'Test' } });
            expect(query).to.include('contains "Test"');
        });

        it('should build $in condition as OR', () => {
            const query = repo._buildQuery({ State: { $in: ['Open', 'Closed'] } });
            expect(query).to.include(' OR ');
            expect(query).to.include('State');
        });

        it('should build comparison operators', () => {
            const query = repo._buildQuery({
                Estimate: { $gt: 0, $lte: 10 }
            });
            expect(query).to.include('> "0"');
            expect(query).to.include('<= "10"');
        });

        it('should build nested field conditions', () => {
            const query = repo._buildQuery({ Project: { Name: 'MyProject' } });
            expect(query).to.include('Project.Name');
        });

        it('should build $and conditions', () => {
            const query = repo._buildQuery({
                $and: [{ State: 'Open' }, { Priority: 'High' }]
            });
            expect(query).to.include(' AND ');
        });

        it('should build $or conditions', () => {
            const query = repo._buildQuery({
                $or: [{ State: 'Open' }, { State: 'Closed' }]
            });
            expect(query).to.include(' OR ');
        });

        it('should AND $or condition with sibling fields', () => {
            const query = repo._buildQuery({
                $or: [{ State: 'Open' }, { State: 'Closed' }],
                Priority: 'High'
            });
            expect(query).to.include(' OR ');
            expect(query).to.include(' AND ');
            expect(query).to.include('State');
            expect(query).to.include('Priority');
        });

        it('should AND $and condition with sibling fields', () => {
            const query = repo._buildQuery({
                $and: [{ State: 'Open' }, { Severity: 'Critical' }],
                Priority: 'High'
            });
            expect(query).to.include(' AND ');
            expect(query).to.include('State');
            expect(query).to.include('Severity');
            expect(query).to.include('Priority');
        });

        it('should emit null equality condition for null field value', () => {
            const query = repo._buildQuery({ Owner: null });
            expect(query).to.equal('(Owner = null)');
        });

        it('should translate $ne null into a Rally "is not null" condition', () => {
            const query = repo._buildQuery({ WorkProduct: { $ne: null } });
            expect(query).to.equal('(WorkProduct != null)');
        });

        it('should translate $eq null into a Rally "is null" condition', () => {
            const query = repo._buildQuery({ Owner: { $eq: null } });
            expect(query).to.equal('(Owner = null)');
        });

        it('should keep a null (in)equality operator alongside sibling conditions', () => {
            const query = repo._buildQuery({ Owner: { $ne: null }, State: 'Open' });
            expect(query).to.equal('((Owner != null) AND (State = "Open"))');
        });

        it('should reject null operands for operators other than $eq and $ne', () => {
            expect(() => repo._buildQuery({ PlanEstimate: { $gt: null } })).to.throw(RallyValidationError, /does not accept null/);
            expect(() => repo._buildQuery({ Name: { $contains: null } })).to.throw(RallyValidationError);
        });

        it('should still skip undefined operator operands silently', () => {
            const query = repo._buildQuery({ PlanEstimate: { $gt: undefined }, State: 'Open' });
            expect(query).to.equal('(State = "Open")');
        });

        it('should make an empty $in match nothing instead of dropping the condition', () => {
            expect(repo._buildQuery({ ObjectID: { $in: [] } })).to.equal('(ObjectID = 0)');
            expect(repo._buildQuery({ State: [] })).to.equal('(ObjectID = 0)');
            expect(repo._buildQuery({ State: { $in: [undefined] } })).to.equal('(ObjectID = 0)');
            expect(repo._buildQuery({ ObjectID: { $in: [] }, State: 'Open' })).to.equal('((ObjectID = 0) AND (State = "Open"))');
        });

        it('should translate null items inside $in into "is null" alternatives', () => {
            expect(repo._buildQuery({ Owner: { $in: [null] } })).to.equal('(Owner = null)');
            expect(repo._buildQuery({ Owner: { $in: [null, 'x'] } })).to.equal('((Owner = null) OR (Owner = "x"))');
            expect(repo._buildQuery({ Owner: [null, 'x'] })).to.equal('((Owner = null) OR (Owner = "x"))');
        });

        it('should reject a non-array $in operand', () => {
            expect(() => repo._buildQuery({ State: { $in: 'Open' } })).to.throw(RallyValidationError, /requires an array/);
        });

        it('should make an empty $or match nothing', () => {
            expect(repo._buildQuery({ $or: [] })).to.equal('(ObjectID = 0)');
            expect(repo._buildQuery({ $or: [], State: 'Open' })).to.equal('((ObjectID = 0) AND (State = "Open"))');
            // Alternatives that carry no constraint are still ignored (unchanged behaviour).
            // A single remaining alternative is not double-wrapped: Rally rejects `((State = "Open"))`.
            expect(repo._buildQuery({ $or: [{ State: 'Open' }, {}] })).to.equal('(State = "Open")');
        });

        it('should nest three or more AND/OR terms pairwise so Rally can parse them', () => {
            expect(repo._buildQuery({ State: 'Open', Priority: 'High', Severity: 'Critical' }))
                .to.equal('(((State = "Open") AND (Priority = "High")) AND (Severity = "Critical"))');
            expect(repo._buildQuery({ FormattedID: { $in: ['DE1', 'DE2', 'DE3'] } }))
                .to.equal('(((FormattedID = "DE1") OR (FormattedID = "DE2")) OR (FormattedID = "DE3"))');
        });

        it('should only ever emit queries that match the Rally grammar', () => {
            const date = new Date('2026-01-02T03:04:05.678Z');
            const cases: Record<string, unknown>[] = [
                { State: 'Open' },
                { State: 'Open', Priority: 'High' },
                { State: 'Open', Priority: 'High', Severity: 'Critical', Owner: null },
                { State: ['Open', 'Submitted', 'Fixed', null] },
                { FormattedID: { $in: ['DE1', 'DE2', 'DE3', 'DE4'] } },
                { PlanEstimate: { $gt: 1, $lte: 8, $ne: 5 } },
                { Project: { Name: 'P', State: 'Open', Owner: null } },
                { $or: [{ State: 'Open' }, { State: 'Fixed' }, { Priority: 'High' }] },
                { $or: [{ State: 'Open' }] },
                { $or: [{ State: 'Open' }, {}] },
                { $and: [{ State: 'Open' }, { Priority: 'High' }, { Severity: 'Minor' }] },
                { $or: [{ State: 'Open', Priority: 'High' }, { State: { $in: ['A', 'B', 'C'] } }], CreationDate: { $gte: date }, Tags: { $contains: 'QA' } },
                { $or: [], State: 'Open', Priority: 'High' }
            ];

            for (const where of cases) {
                const query = repo._buildQuery(where);
                expect(rallyQueryParseError(query), `${JSON.stringify(where)} → ${query}`).to.equal(null);
            }
        });

        it('should serialize Date values as ISO 8601 in every operator position', () => {
            const date = new Date('2026-01-02T03:04:05.678Z');
            expect(repo._buildQuery({ CreationDate: { $gt: date } })).to.equal('(CreationDate > "2026-01-02T03:04:05.678Z")');
            expect(repo._buildQuery({ CreationDate: date })).to.equal('(CreationDate = "2026-01-02T03:04:05.678Z")');
            expect(repo._buildQuery({ CreationDate: { $ne: date } })).to.equal('(CreationDate != "2026-01-02T03:04:05.678Z")');
            expect(repo._buildQuery({ CreationDate: [date] })).to.equal('(CreationDate = "2026-01-02T03:04:05.678Z")');
        });

        it('should reject invalid Date values', () => {
            expect(() => repo._buildQuery({ CreationDate: { $lt: new Date('nope') } })).to.throw(RallyValidationError, /Invalid Date/);
        });

        it('should drop undefined field values silently', () => {
            const query = repo._buildQuery({ Owner: undefined, Name: 'Test' });
            expect(query).to.not.include('Owner');
            expect(query).to.include('Name');
        });

        it('should handle array values as implicit $in', () => {
            const query = repo._buildQuery({ State: ['Open', 'Closed'] });
            expect(query).to.include(' OR ');
        });

        it('should preserve non-Rally URLs in string filters', () => {
            const query = repo._buildQuery({ Description: 'https://example.com/docs/spec' });
            expect(query).to.include('(Description = "https://example.com/docs/spec")');
        });

        it('should normalize slash-delimited entity refs in filters', () => {
            const query = repo._buildQuery({ Feature: { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/portfolioitem/feature/123' } });
            expect(query).to.include('(Feature = "/portfolioitem/feature/123")');
        });

        it('should reject invalid query field paths', () => {
            expect(() => repo._buildQuery({ 'Name) OR (State': 'Open' })).to.throw('Invalid query field path');
        });

        it('should reject invalid nested query field paths in operator clauses', () => {
            expect(() => repo._buildQuery({ 'Project.Name]': { $contains: 'Core' } })).to.throw('Invalid query field path');
        });

        it('should reject unsupported query operators', () => {
            expect(() => repo._buildQuery({ Name: { $eqq: 'Test' } })).to.throw('Unsupported query operator: $eqq');
        });
    });

    describe('Reference Handling', () => {
        let repo: any;

        beforeEach(() => {
            repo = new RallyRepository('defect', createMockClient());
        });

        it('should convert absolute refs to relative', () => {
            const rel = repo._toRelativeRef('https://rally1.rallydev.com/slm/webservice/v2.0/defect/123');
            expect(rel).to.equal('/defect/123');
        });

        it('should keep already relative refs unchanged', () => {
            const rel = repo._toRelativeRef('/defect/123');
            expect(rel).to.equal('/defect/123');
        });

        it('should preserve slash-delimited entity types when converting refs', () => {
            const rel = repo._toRelativeRef('https://rally1.rallydev.com/slm/webservice/v2.0/portfolioitem/feature/123');
            expect(rel).to.equal('/portfolioitem/feature/123');
        });
    });

    describe('Options Normalization', () => {
        let repo: any;

        beforeEach(() => {
            repo = new RallyRepository('defect', createMockClient());
        });

        it('should normalize pageSize to pagesize', () => {
            const opts = repo._normalizeOptions({ pageSize: 50 });
            expect(opts.pagesize).to.equal(50);
        });

        it('should normalize orderBy to order', () => {
            const opts = repo._normalizeOptions({ orderBy: 'Name asc' });
            expect(opts.order).to.equal('Name asc');
        });

        it('should normalize limit to maxResults', () => {
            const opts = repo._normalizeOptions({ limit: 100 });
            expect(opts.maxResults).to.equal(100);
        });

        it('should parse unified fetch with relationships', () => {
            const opts = repo._normalizeOptions({
                select: ['ObjectID', 'Name', 'Owner.DisplayName']
            });
            expect(opts.fetch).to.include('Owner');
            expect(opts.include).to.include('Owner.DisplayName');
        });

        it('should handle multiple dot-notation paths via select', () => {
            const opts = repo._normalizeOptions({
                select: ['ObjectID', 'Project.Name', 'Owner.DisplayName']
            });

            expect(opts.include).to.include('Owner.DisplayName');
            expect(opts.include).to.include('Project.Name');
        });

        it('should normalize select when passed as a comma-delimited string', () => {
            const opts = repo._normalizeOptions({
                select: 'Owner.DisplayName, Project.Name, Owner.DisplayName'
            });

            expect(opts.include).to.include('Owner.DisplayName');
            expect(opts.include).to.include('Project.Name');
        });
    });

    describe('CRUD Operations', () => {
        it('should call client.query on find', async () => {
            let called = false;
            const client = createMockClient({
                query: async () => { called = true; return [mockDefect]; }
            });
            const repo = new RallyRepository('defect', client);
            await repo.find();
            expect(called).to.equal(true);
        });

        it('should strip read-only fields on create', async () => {
            let sentData: any;
            const client = createMockClient({
                create: async (_type: string, data: any) => { sentData = data; return { ObjectID: '123', ...data }; }
            });
            const repo = new RallyRepository('defect', client);
            await repo.create({ ObjectID: '999', _ref: '/x', Name: 'Test' });
            expect(sentData).to.not.have.property('ObjectID');
            expect(sentData).to.not.have.property('_ref');
            expect(sentData.Name).to.equal('Test');
        });

        it('should call update with objectId', async () => {
            let calledId: string | undefined;
            const client = createMockClient({
                update: async (_type: string, id: string, _data: any) => { calledId = id; return { ObjectID: id }; }
            });
            const repo = new RallyRepository('defect', client);
            await repo.update('12345', { Name: 'Updated' });
            expect(calledId).to.equal('12345');
        });

        it('should send only dirty fields when saving a tracked entity', async () => {
            let sentData: any;
            const client = createMockClient({
                update: async (_type: string, id: string, data: any) => {
                    sentData = data;
                    return { ObjectID: id, ...data };
                }
            });
            const repo = new RallyRepository('defect', client, RallyEntity);
            const entity = new RallyEntity({ ObjectID: '12345', Name: 'Original', State: 'Open' });

            entity.Name = 'Updated';
            await repo.save(entity);

            expect(sentData).to.deep.equal({ Name: 'Updated' });
        });

        it('should skip the client call when a tracked entity only changed read-only fields', async () => {
            let updateCalls = 0;
            const client = createMockClient({
                update: async () => {
                    updateCalls += 1;
                    return { ObjectID: '12345' };
                }
            });
            const repo = new RallyRepository('defect', client, RallyEntity);
            const entity = new RallyEntity({ ObjectID: '12345', Name: 'Original', FormattedID: 'DE1' });

            entity.FormattedID = 'DE2';
            const result = await repo.save(entity);

            expect(updateCalls).to.equal(0);
            expect(result).to.equal(entity);
        });

        it('should call delete with objectId', async () => {
            let calledId: string | undefined;
            const client = createMockClient({
                delete: async (_type: string, id: string) => { calledId = id; return true; }
            });
            const repo = new RallyRepository('defect', client);
            const deleted = await repo.delete('12345');
            expect(calledId).to.equal('12345');
            expect(deleted).to.equal(true);
        });

        it('should propagate delete failures from the client', async () => {
            const client = createMockClient({
                delete: async () => {
                    throw new Error('Delete denied');
                }
            });
            const repo = new RallyRepository('defect', client);

            try {
                await repo.delete('12345');
                expect.fail('Expected delete to reject');
            } catch (error: any) {
                expect(String(error?.message ?? error)).to.include('Delete denied');
            }
        });

        it('should normalize slash-delimited refs during save payload preparation', async () => {
            let sentData: any;
            const client = createMockClient({
                create: async (_type: string, data: any) => { sentData = data; return { ObjectID: '123', ...data }; }
            });
            const repo = new RallyRepository('hierarchicalrequirement', client);

            await repo.save({
                Name: 'Story with feature',
                Feature: { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/portfolioitem/feature/123' }
            });

            expect(sentData.Feature).to.deep.equal({ _ref: '/portfolioitem/feature/123' });
        });

        it('should preserve supported nested objects and arrays during save payload preparation', async () => {
            let sentData: any;
            const client = createMockClient({
                create: async (_type: string, data: any) => {
                    sentData = data;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('vsmproduct', client);

            await repo.save({
                Name: 'Product',
                SourceSystemMetaData: {
                    revision: 2,
                    owner: { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/user/42' }
                },
                Labels: ['core', 'publish'],
                History: [{ Revision: 1, Author: { ObjectID: 99 } }]
            });

            expect(sentData).to.deep.equal({
                Name: 'Product',
                SourceSystemMetaData: {
                    revision: 2,
                    owner: { _ref: '/user/42' }
                },
                Labels: ['core', 'publish'],
                History: [{ Revision: 1, Author: { ObjectID: 99 } }]
            });
        });

        it('should preserve null fields in update payloads so callers can clear values', async () => {
            let sentData: any;
            const client = createMockClient({
                update: async (_type: string, id: string, data: any) => {
                    sentData = data;
                    return { ObjectID: id, ...data };
                }
            });
            const repo = new RallyRepository('defect', client, RallyEntity);
            const entity = new RallyEntity({ ObjectID: '12345', Name: 'Original', Owner: { _ref: '/user/1' } });

            entity.Owner = null;
            await repo.save(entity);

            expect(sentData).to.deep.equal({ Owner: null });
        });

        it('should preserve nested null values during save payload preparation', async () => {
            let sentData: any;
            const client = createMockClient({
                create: async (_type: string, data: any) => {
                    sentData = data;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            await repo.save({
                Name: 'Defect with cleared nested field',
                Metadata: {
                    owner: null,
                    revision: 2
                }
            });

            expect(sentData).to.deep.equal({
                Name: 'Defect with cleared nested field',
                Metadata: {
                    owner: null,
                    revision: 2
                }
            });
        });

        it('should fail save when string tags cannot be resolved or created', async () => {
            const client = createMockClient({
                query: async () => [],
                create: async (type: string, data: any) => {
                    if (type === 'tag') {
                        throw new Error(`Could not create tag ${data.Name}`);
                    }

                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            try {
                await repo.save({
                    Name: 'Defect with invalid tags',
                    Tags: ['BrokenTag']
                });
                expect.fail('Expected save to reject when tag creation fails');
            } catch (error: any) {
                expect(String(error?.message ?? error)).to.include('Failed to resolve or create Rally tags for defect: BrokenTag');
            }
        });

        it('should keep ref-based tags while still failing unresolved string tags', async () => {
            let entityCreateCalls = 0;
            const client = createMockClient({
                query: async () => [],
                create: async (type: string, data: any) => {
                    if (type === 'tag') {
                        throw new Error(`Could not create tag ${data.Name}`);
                    }

                    entityCreateCalls += 1;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            try {
                await repo.save({
                    Name: 'Defect with mixed tags',
                    Tags: [{ _ref: '/tag/42' }, 'BrokenTag']
                });
                expect.fail('Expected save to reject when one tag cannot be created');
            } catch (error: any) {
                expect(String(error?.message ?? error)).to.include('BrokenTag');
                expect(entityCreateCalls).to.equal(0);
            }
        });

        it('should deduplicate _ref-based tag objects in write payload', async () => {
            let entityPayload: any;
            const client = createMockClient({
                create: async (type: string, data: any) => {
                    if (type !== 'tag') { entityPayload = data; }
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            await repo.save({
                Name: 'Defect with dup tags',
                Tags: [{ _ref: '/tag/1' }, { _ref: '/tag/1' }, { _ref: '/tag/2' }]
            });

            expect(entityPayload.Tags).to.have.length(2);
            expect(entityPayload.Tags).to.deep.include({ _ref: '/tag/1' });
            expect(entityPayload.Tags).to.deep.include({ _ref: '/tag/2' });
        });

        it('should resolve existing tags, create missing tags, and preserve deduped order', async () => {
            let entityPayload: any;
            const tagCreates: string[] = [];
            const client = createMockClient({
                query: async (_type: string, options: { query?: string }) => {
                    if (options.query?.includes('ExistingTag')) {
                        return [{ _ref: '/tag/1', Name: 'ExistingTag' }];
                    }

                    if (options.query?.includes('NewTag')) {
                        return [];
                    }

                    return [];
                },
                create: async (type: string, data: any) => {
                    if (type === 'tag') {
                        tagCreates.push(data.Name);
                        return { _ref: '/tag/2', Name: data.Name };
                    }

                    entityPayload = data;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            await repo.save({
                Name: 'Defect with tags',
                Tags: ['ExistingTag', 'NewTag', 'ExistingTag']
            });

            expect(tagCreates).to.deep.equal(['NewTag']);
            expect(entityPayload.Tags).to.deep.equal([
                { _ref: '/tag/1' },
                { _ref: '/tag/2' }
            ]);
        });

        it('should recover when tag creation loses a race and the tag exists on re-read', async () => {
            let entityPayload: any;
            let tagLookupCount = 0;

            const client = createMockClient({
                query: async (_type: string, options: { query?: string }) => {
                    if (!options.query?.includes('RaceTag')) {
                        return [];
                    }

                    tagLookupCount += 1;
                    return tagLookupCount === 1
                        ? []
                        : [{ _ref: '/tag/88', Name: 'RaceTag' }];
                },
                create: async (type: string, data: any) => {
                    if (type === 'tag') {
                        throw new Error(`Duplicate tag ${data.Name}`);
                    }

                    entityPayload = data;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            await repo.save({
                Name: 'Defect with racing tag',
                Tags: ['RaceTag']
            });

            expect(tagLookupCount).to.equal(2);
            expect(entityPayload.Tags).to.deep.equal([{ _ref: '/tag/88' }]);
        });

        it('should recover when tag creation returns without _ref but the tag can be re-read', async () => {
            let entityPayload: any;
            let tagLookupCount = 0;

            const client = createMockClient({
                query: async (_type: string, options: { query?: string }) => {
                    if (!options.query?.includes('EventuallyConsistentTag')) {
                        return [];
                    }

                    tagLookupCount += 1;
                    return tagLookupCount === 1
                        ? []
                        : [{ _ref: '/tag/99', Name: 'EventuallyConsistentTag' }];
                },
                create: async (type: string, data: any) => {
                    if (type === 'tag') {
                        return { Name: data.Name };
                    }

                    entityPayload = data;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            await repo.save({
                Name: 'Defect with eventually consistent tag',
                Tags: ['EventuallyConsistentTag']
            });

            expect(tagLookupCount).to.equal(2);
            expect(entityPayload.Tags).to.deep.equal([{ _ref: '/tag/99' }]);
        });

        it('should pass normalized fetch to get and eager-load includes in findOne by id', async () => {
            const includeCalls: string[][] = [];
            const client = createMockClient({
                get: async (type: string, id: string, options: { fetch?: string }) => {
                    expect(type).to.equal('hierarchicalrequirement');
                    expect(id).to.equal('123');
                    expect(options.fetch).to.equal('ObjectID,Name,Project');
                    return { ObjectID: 123, Name: 'Story', Project: { _ref: '/project/1' } };
                }
            });
            const repo = new RallyRepository('hierarchicalrequirement', client, RallyEntity, { project: RallyEntity });

            repo.relationshipLoader.loadRelationships = async (entity: any, include: string[] = []) => {
                includeCalls.push(include);
                (entity as any).Project = { Name: 'Project 1' };
                return entity;
            };

            const entity = await repo.findOne('123', {
                select: ['ObjectID', 'Name', 'Project.Name']
            });

            expect(includeCalls).to.deep.equal([['ObjectID', 'Name', 'Project.Name']]);
            expect(entity?.ObjectID).to.equal(123);
            expect(entity?.Project.Name).to.equal('Project 1');
        });

        it('should expose eager-loaded belongsTo relations as typed models instead of LazyLink wrappers', async () => {
            class ProjectModel extends RallyEntity {
                static entityType = 'project';
            }

            class StoryModel extends RallyEntity {
                static entityType = 'hierarchicalrequirement';
                static relations = {
                    Project: { type: 'belongsTo', entity: 'project', foreignKey: 'Project' }
                };
            }

            const client = createMockClient({
                get: async () => ({
                    ObjectID: 123,
                    Name: 'Story',
                    Project: { _ref: '/project/1' }
                })
            });

            const repo = new RallyRepository('hierarchicalrequirement', client, StoryModel, {
                project: ProjectModel,
                hierarchicalrequirement: StoryModel
            });

            repo.relationshipLoader.loadRelationships = async (entity: any) => {
                entity._data.Project = { _ref: '/project/1', _type: 'project', Name: 'Project 1' };
                return entity;
            };

            const entity = await repo.findOne('123', {
                select: ['Project.Name']
            });

            expect(entity).to.be.instanceOf(StoryModel);
            expect(entity?.Project).to.be.instanceOf(ProjectModel);
            expect(entity?.Project).to.not.be.instanceOf(LazyLink);
            expect(entity?.Project.Name).to.equal('Project 1');
            expect(entity?.toJSON().Project).to.deep.equal({ _ref: '/project/1', _type: 'project', Name: 'Project 1' });
        });
    });

    describe('maxResults on single-page finders', () => {
        const recordingClient = () => {
            const calls: Array<{ method: string; options: any }> = [];
            const client = createMockClient({
                query: async (_type: string, options: any) => { calls.push({ method: 'query', options }); return []; },
                queryAll: async (_type: string, options: any) => { calls.push({ method: 'queryAll', options }); return []; }
            });
            return { calls, repo: new RallyRepository('defect', client) };
        };

        it('should keep find() to one page when maxResults is not given', async () => {
            const { calls, repo } = recordingClient();
            await repo.find({ query: '(State = "Open")' });
            expect(calls).to.have.length(1);
            expect(calls[0].method).to.equal('query');
            expect(calls[0].options.query).to.equal('(State = "Open")');
        });

        it('should page find() up to maxResults, sizing pages to it', async () => {
            const { calls, repo } = recordingClient();
            await repo.find({ query: '(State = "Open")', maxResults: 4000 });
            expect(calls[0].method).to.equal('queryAll');
            expect(calls[0].options).to.include({ query: '(State = "Open")', maxResults: 4000, pagesize: 2000 });

            await repo.find({ maxResults: 20 });
            expect(calls[1].options).to.include({ maxResults: 20, pagesize: 20 });
        });

        it('should page findBy() up to maxResults and accept the limit alias', async () => {
            const { calls, repo } = recordingClient();
            await repo.findBy({ where: { State: 'Open' }, limit: 300 } as any);
            expect(calls[0].method).to.equal('queryAll');
            expect(calls[0].options).to.include({ query: '(State = "Open")', maxResults: 300, pagesize: 300 });
        });

        it('should keep an explicit pagesize when paging up to maxResults', async () => {
            const { calls, repo } = recordingClient();
            await repo.findBy({ where: { State: 'Open' }, maxResults: 500, pagesize: 100 });
            expect(calls[0].options).to.include({ maxResults: 500, pagesize: 100 });
        });

        it('should leave findAllBy() paging defaults untouched', async () => {
            const { calls, repo } = recordingClient();
            await repo.findAllBy({ where: { State: 'Open' }, maxResults: 50 });
            expect(calls[0].method).to.equal('queryAll');
            expect(calls[0].options.pagesize).to.equal(undefined);
        });

        it('should make findOneBy() a single one-row request even when given maxResults', async () => {
            const { calls, repo } = recordingClient();
            await repo.findOneBy({ where: { State: 'Open' }, maxResults: 4000 });
            expect(calls).to.have.length(1);
            expect(calls[0].method).to.equal('query');
            expect(calls[0].options).to.include({ pagesize: 1, start: 1 });
        });
    });

    describe('related fields filled in place', () => {
        class UserModel extends RallyEntity {
            static entityType = 'user';
            static relations = {};
        }

        class StoryModel extends RallyEntity {
            static entityType = 'hierarchicalrequirement';
            static relations = {
                Owner: { type: 'belongsTo', entity: 'user', foreignKey: 'Owner' },
                Tasks: { type: 'hasMany', entity: 'task', foreignKey: 'Tasks', isCollection: true }
            };
        }

        const registry = { user: UserModel, hierarchicalrequirement: StoryModel };

        it('should ask Rally to fill single-object relations in the parent fetch', () => {
            const repo = new RallyRepository('hierarchicalrequirement', createMockClient(), StoryModel, registry) as any;

            expect(repo._parseSelect(['FormattedID', 'Owner.DisplayName', 'Owner.EmailAddress']).fetch)
                .to.deep.equal(['FormattedID', 'Owner', 'DisplayName', 'ObjectID', 'EmailAddress']);
            expect(repo._parseSelect(['Owner']).fetch).to.deep.equal(['Owner', 'ObjectID']);
            // Rally fills nested single objects at any depth, so every segment is named.
            expect(repo._parseSelect(['Owner.Manager.DisplayName']).fetch).to.deep.equal(['Owner', 'Manager', 'DisplayName', 'ObjectID']);
            // Collections are never filled in place, and a wildcard needs a real load.
            expect(repo._parseSelect(['Tasks.Name']).fetch).to.deep.equal(['Tasks']);
            expect(repo._parseSelect(['Owner.*']).fetch).to.deep.equal(['Owner']);
        });

        it('should not re-read related objects that Rally already filled in place', async () => {
            const userQueries: string[] = [];
            const client = createMockClient({
                queryAll: async (type: string, options: any) => {
                    if (type === 'user') {
                        userQueries.push(options.query);
                        return [];
                    }
                    return [1, 2, 3].map(id => ({
                        _ref: `/hierarchicalrequirement/${id}`,
                        _type: 'HierarchicalRequirement',
                        FormattedID: `US${id}`,
                        Owner: { _ref: `/user/${id}`, _type: 'User', ObjectID: id, DisplayName: `User ${id}` }
                    }));
                }
            });

            const repo = new RallyRepository('hierarchicalrequirement', client, StoryModel, registry);
            const stories = await repo.findAllBy({ select: ['FormattedID', 'Owner.DisplayName'] });

            expect(userQueries).to.deep.equal([]);
            expect(stories.map(s => s.Owner?.DisplayName)).to.deep.equal(['User 1', 'User 2', 'User 3']);
            expect(stories[0].Owner).to.be.instanceOf(UserModel);
        });

        it('should still load related objects that arrive without the requested fields', async () => {
            const userQueries: string[] = [];
            const client = createMockClient({
                queryAll: async (type: string, options: any) => {
                    if (type === 'user') {
                        userQueries.push(options.query);
                        return [{ _ref: '/user/1', _type: 'User', ObjectID: 1, DisplayName: 'Loaded' }];
                    }
                    return [{ _ref: '/hierarchicalrequirement/1', _type: 'HierarchicalRequirement', Owner: { _ref: '/user/1', _type: 'User' } }];
                }
            });

            const repo = new RallyRepository('hierarchicalrequirement', client, StoryModel, registry);
            const [story] = await repo.findAllBy({ select: ['Owner.DisplayName'] });

            expect(userQueries).to.deep.equal(['(ObjectID = 1)']);
            expect(story.Owner?.DisplayName).to.equal('Loaded');
        });
    });

    describe('Additional Coverage', () => {
        it('should delegate count to client.queryCount', async () => {
            const client = createMockClient({
                queryCount: async () => 42
            });
            const repo = new RallyRepository('defect', client);

            const result = await repo.count({});

            expect(result).to.equal(42);
        });

        it('should return false from exists when no entity matches', async () => {
            const client = createMockClient({ query: async () => [] });
            const repo = new RallyRepository('defect', client);

            const result = await repo.exists({ State: 'NonExistentState' });

            expect(result).to.equal(false);
        });

        it('should extract ObjectID from entity object in remove', async () => {
            let deletedId: string | undefined;
            const client = createMockClient({
                delete: async (_type: string, id: string) => { deletedId = id; return true; }
            });
            const repo = new RallyRepository('defect', client);

            const result = await repo.remove({ ObjectID: '99999' });

            expect(deletedId).to.equal('99999');
            expect(result).to.equal(true);
        });

        it('should throw when remove receives an object without ObjectID or id', async () => {
            const repo = new RallyRepository('defect', createMockClient());

            try {
                await repo.remove({ Name: 'No ID here' } as any);
                expect.fail('Expected remove to throw');
            } catch (error: any) {
                expect(String(error.message)).to.include('ObjectID');
            }
        });

        it('should pass raw entity data directly to create without pre-normalizing for new entities', async () => {
            let capturedPayload: any;
            const client = createMockClient({
                create: async (_type: string, data: any) => {
                    capturedPayload = data;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            await repo.save({
                Name: 'New Defect',
                Feature: { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/portfolioitem/feature/42' }
            });

            expect(capturedPayload.Name).to.equal('New Defect');
            expect(capturedPayload.Feature).to.deep.equal({ _ref: '/portfolioitem/feature/42' });
        });

        it('should normalize select string with no dot notation to fetch field list', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;

            const opts = repo._normalizeOptions({ select: 'ObjectID,Name,State' });

            expect(opts.fetch).to.equal('ObjectID,Name,State');
            // Scalar fields are also added to include for single-segment relation discovery;
            // the smart isLeaf filter in RelationshipLoader filters them out harmlessly.
            expect(opts.include).to.include('ObjectID');
            expect(opts.include).to.include('Name');
            expect(opts.include).to.include('State');
        });

        it('should return empty arrays from _parseSelect when selectSpec is empty', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;

            const result = repo._parseSelect('');

            expect(result.fetch).to.deep.equal([]);
            expect(result.include).to.deep.equal([]);
        });

        it('should return empty includes from _normalizeOptions when select is not provided', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;

            const opts = repo._normalizeOptions({ select: 'ObjectID' });

            expect(opts.fetch).to.equal('ObjectID');
        });

        it('should strip [TypeFilter] suffixes from fetch but keep them verbatim in include', () => {
            const repo = new RallyRepository('testset', createMockClient()) as any;

            const result = repo._parseSelect(['Name', 'WorkProducts[HierarchicalRequirement].TestCases', 'WorkProducts[Defect]']);

            expect(result.fetch).to.deep.equal(['Name', 'WorkProducts']);
            expect(result.include).to.deep.equal(['Name', 'WorkProducts[HierarchicalRequirement].TestCases', 'WorkProducts[Defect]']);
        });

        it('should map the "*" wildcard to fetch=true and no eager-load paths', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;

            const opts = repo._normalizeOptions({ select: ['*', 'Owner.DisplayName'] });

            expect(opts.fetch).to.equal('true');
            expect(opts.include).to.equal(undefined);
            expect(opts.select).to.equal(undefined);
        });

        it('should drop the legacy fetch/include options instead of forwarding them to the client', async () => {
            let capturedOptions: any;
            const client = createMockClient({
                query: async (_type: string, options: any) => {
                    capturedOptions = options;
                    return [];
                }
            });
            const repo = new RallyRepository('defect', client) as any;

            await repo.find({ fetch: ['Name'], include: ['Owner.Name'], select: ['ObjectID'] });

            expect(capturedOptions.fetch).to.equal('ObjectID');
            expect(capturedOptions.include).to.equal(undefined);
        });

        it('should build the hydration include tree from plain relation names, ignoring type filters', () => {
            const repo = new RallyRepository('testset', createMockClient()) as any;

            const tree = repo._buildIncludeTree(['WorkProducts[HierarchicalRequirement].TestCases.Name', 'WorkProducts[Defect]']);

            expect(Object.keys(tree)).to.deep.equal(['WorkProducts']);
            expect(Object.keys(tree.WorkProducts.children)).to.deep.equal(['TestCases']);
            expect(Object.keys(tree.WorkProducts.children.TestCases.children)).to.deep.equal(['Name']);
        });

        it('should skip the client update call when a tracked entity has no changes at all', async () => {
            let updateCalls = 0;
            const client = createMockClient({
                update: async () => {
                    updateCalls += 1;
                    return { ObjectID: '12345' };
                }
            });
            const repo = new RallyRepository('defect', client, RallyEntity);
            const entity = new RallyEntity({ ObjectID: '12345', Name: 'Unchanged' });

            // Entity is tracked but no property has been modified
            const result = await repo.update('12345', entity);

            expect(updateCalls).to.equal(0);
            expect(result).to.equal(entity);
        });

        it('should return a fallback entity when update cleanData is empty and updateData is not a tracked entity', async () => {
            let updateCalls = 0;
            const client = createMockClient({
                update: async () => {
                    updateCalls += 1;
                    return { ObjectID: '12345' };
                }
            });
            const repo = new RallyRepository('defect', client);

            // Plain object whose only fields are read-only: after stripping they leave cleanData empty
            const result = await repo.update('12345', { _ref: '/defect/12345', FormattedID: 'DE99' });

            expect(updateCalls).to.equal(0);
            expect((result as any).ObjectID).to.equal('12345');
        });

        it('should return true from exists when an entity matches criteria', async () => {
            const client = createMockClient({ query: async () => [{ ObjectID: '1' }] });
            const repo = new RallyRepository('defect', client);

            const result = await repo.exists({ Name: 'Test' });

            expect(result).to.equal(true);
        });

        it('should pass a where query to count', async () => {
            let capturedOptions: any;
            const client = createMockClient({
                queryCount: async (_type: string, opts: any) => {
                    capturedOptions = opts;
                    return 7;
                }
            });
            const repo = new RallyRepository('defect', client);

            const result = await repo.count({ Name: 'My Defect' });

            expect(result).to.equal(7);
            expect(capturedOptions?.query).to.include('Name');
        });

        it('should warn on non-filterable fields in count()', async () => {
            const warnings: string[] = [];
            const client = createMockClient({
                queryCount: async () => 3
            });
            (client as any).logger = {
                debug: () => {},
                info: () => {},
                warn: (msg: string) => { warnings.push(msg); },
                error: () => {}
            };

            class DefectModel extends RallyEntity {
                static entityType = 'defect';
                static fields = {
                    Description: { filterable: false }
                };
            }

            const repo = new RallyRepository('defect', client, DefectModel as any);
            await repo.count({ Description: 'bug' });

            expect(warnings.some(w => w.includes('Description') && w.includes('non-filterable'))).to.equal(true);
        });

        it('should return null from findOne when the entity is not found', async () => {
            const client = createMockClient({ get: async () => null });
            const repo = new RallyRepository('defect', client);

            const result = await repo.findOne('99999');

            expect(result).to.be.null;
        });

        it('should throw on the first failing tag creation rather than attempting all tags', async () => {
            let createCalls = 0;
            const client = createMockClient({
                query: async () => [],
                create: async (type: string) => {
                    if (type === 'tag') {
                        createCalls += 1;
                        throw new Error('Tag service unavailable');
                    }
                    return { ObjectID: '123' };
                }
            });
            const repo = new RallyRepository('defect', client);

            try {
                await repo.save({
                    Name: 'Defect with 3 tags',
                    Tags: ['TagA', 'TagB', 'TagC']
                });
                expect.fail('Expected save to reject');
            } catch (error: any) {
                // Fail-fast: only 1 create call for the first tag, not 3
                expect(createCalls).to.equal(1);
                expect(String(error?.message ?? error)).to.include('Failed to resolve or create Rally tags');
            }
        });

        it('should delegate findOne with a criteria object to findOneBy', async () => {
            let capturedOptions: any;
            const client = createMockClient({
                query: async (_type: string, opts: any) => {
                    capturedOptions = opts;
                    return [{ ObjectID: '123', Name: 'Found' }];
                }
            });
            const repo = new RallyRepository('defect', client);

            const result = await repo.findOne({ Name: 'Found' });

            expect(result).to.not.be.null;
            expect(capturedOptions?.query).to.include('Name');
        });

        it('should update, not create, an entity that carries _ref but no ObjectID', async () => {
            // Typical after `select: ['Name']`: Rally returns _ref but ObjectID was not selected.
            const calls: string[] = [];
            const client = createMockClient({
                create: async () => { calls.push('create'); return { ObjectID: '999' }; },
                update: async (_type: string, id: string, data: any) => { calls.push(`update:${id}:${JSON.stringify(data)}`); return { ObjectID: id, ...data }; }
            });
            const repo = new RallyRepository('defect', client, RallyEntity);

            const loaded = new RallyEntity({ _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/defect/123', Name: 'Original' });
            loaded.Name = 'Renamed';
            await repo.save(loaded);

            expect(calls).to.deep.equal(['update:123:{"Name":"Renamed"}']);
        });

        it('should refuse to save an entity whose _ref cannot yield an ObjectID', async () => {
            const repo = new RallyRepository('defect', createMockClient(), RallyEntity);

            try {
                await repo.save({ _ref: '/defect/not-an-id', Name: 'x' });
                expect.fail('save() should have thrown');
            } catch (error: any) {
                expect(error).to.be.instanceOf(RallyValidationError);
                expect(error.message).to.include('Cannot determine the ObjectID');
            }
        });

        it('should remove an entity identified only by its _ref', async () => {
            const deleted: string[] = [];
            const client = createMockClient({ delete: async (_type: string, id: string) => { deleted.push(id); return true; } });
            const repo = new RallyRepository('defect', client);

            await repo.remove({ _ref: '/defect/456' } as any);

            expect(deleted).to.deep.equal(['456']);
        });

        it('should resolve a Rally ref passed to findOne into a plain ObjectID', async () => {
            const gets: string[] = [];
            const client = createMockClient({ get: async (_type: string, id: string) => { gets.push(id); return { ObjectID: 123, Name: 'Loaded' }; } });
            const repo = new RallyRepository('defect', client);

            await repo.findOne('/defect/123');
            await repo.findOne('https://rally1.rallydev.com/slm/webservice/v2.0/defect/123');
            await repo.findOne('123');

            expect(gets).to.deep.equal(['123', '123', '123']);
        });

        it('should reject findOne without an id instead of returning an arbitrary entity', async () => {
            let queryCalls = 0;
            let getCalls = 0;
            const client = createMockClient({
                query: async () => { queryCalls += 1; return [{ ObjectID: '1', Name: 'First of type' }]; },
                get: async () => { getCalls += 1; return { ObjectID: '1' }; }
            });
            const repo = new RallyRepository('defect', client) as any;

            for (const missing of [undefined, null, '', '   ', [], 42n]) {
                try {
                    await repo.findOne(missing);
                    expect.fail(`findOne(${String(missing)}) should have thrown`);
                } catch (error: any) {
                    expect(error).to.be.instanceOf(RallyValidationError, `findOne(${String(missing)})`);
                    expect(error.message).to.include('requires an ObjectID or a where object');
                }
            }

            expect(queryCalls).to.equal(0);
            expect(getCalls).to.equal(0);
        });

        it('should load relationships when include is provided in find()', async () => {
            let includedPaths: string[] | undefined;
            const client = createMockClient({
                query: async () => [mockDefect]
            });
            const repo = new RallyRepository('defect', client);
            repo.relationshipLoader.loadRelationships = async (entities: any, include: string[]) => {
                includedPaths = include;
                return entities;
            };
            await repo.find({ select: ['Owner'] });
            expect(includedPaths).to.deep.equal(['Owner']);
        });

        it('should load relationships when include is provided in findBy()', async () => {
            let includedPaths: string[] | undefined;
            const client = createMockClient({
                query: async () => [mockDefect]
            });
            const repo = new RallyRepository('defect', client);
            repo.relationshipLoader.loadRelationships = async (entities: any, include: string[]) => {
                includedPaths = include;
                return entities;
            };
            await repo.findBy({ select: ['Owner'] });
            expect(includedPaths).to.deep.equal(['Owner']);
        });

        it('should throw when save is called with null', async () => {
            const repo = new RallyRepository('defect', createMockClient());
            try {
                await repo.save(null as any);
                expect.fail('Expected throw');
            } catch (e: any) {
                expect(e.message).to.include('Entity is required');
            }
        });

        it('should use entity._data when entity has _data but no toJSON method', async () => {
            let sentData: any;
            const client = createMockClient({
                create: async (_type: string, data: any) => { sentData = data; return { ObjectID: '999', ...data }; }
            });
            const repo = new RallyRepository('defect', client);
            await repo.save({ _data: { Name: 'FromData' } } as any);
            expect(sentData?.Name).to.equal('FromData');
        });

        it('should throw when create is called with null entity data', async () => {
            const repo = new RallyRepository('defect', createMockClient());
            try {
                await repo.create(null as any);
                expect.fail('Expected throw');
            } catch (e: any) {
                expect(e.message).to.include('Entity data is required');
            }
        });

        it('should throw when update is called with empty objectId', async () => {
            const repo = new RallyRepository('defect', createMockClient());
            try {
                await repo.update('' as any, {});
                expect.fail('Expected throw');
            } catch (e: any) {
                expect(e.message).to.include('ObjectID is required');
            }
        });

        it('should throw when update is called with null updateData', async () => {
            const repo = new RallyRepository('defect', createMockClient());
            try {
                await repo.update('123', null as any);
                expect.fail('Expected throw');
            } catch (e: any) {
                expect(e.message).to.include('Update data is required');
            }
        });

        it('should throw when delete is called with null objectId', async () => {
            const repo = new RallyRepository('defect', createMockClient());
            try {
                await repo.delete(null as any);
                expect.fail('Expected throw');
            } catch (e: any) {
                expect(e.message).to.include('ObjectID is required');
            }
        });

        it('should remove entity by string ID', async () => {
            let deletedId: string | undefined;
            const client = createMockClient({
                delete: async (_type: string, id: string) => { deletedId = id; return true; }
            });
            const repo = new RallyRepository('defect', client);
            const result = await repo.remove('123');
            expect(result).to.equal(true);
            expect(deletedId).to.equal('123');
        });

        it('should pass a raw string where directly through _buildQuery without parsing', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;
            expect(repo._buildQuery('(Name = "Test")')).to.equal('(Name = "Test")');
        });

        it('should return empty string from _buildQuery for non-object non-string where values', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;
            expect(repo._buildQuery(42)).to.equal('');
            expect(repo._buildQuery(false)).to.equal('');
        });
    });

    describe('3.2 Tags Partial Creation', () => {
        it('should throw after creating some tags successfully when a later tag creation fails', async () => {
            const createdTagNames: string[] = [];
            const client = createMockClient({
                query: async () => [],
                create: async (type: string, data: any) => {
                    if (type === 'tag') {
                        if (data.Name === 'TagC') {
                            throw new Error('Tag service unavailable for TagC');
                        }
                        createdTagNames.push(data.Name);
                        return { _ref: `/tag/${createdTagNames.length}`, Name: data.Name };
                    }
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            try {
                await repo.save({ Name: 'Defect', Tags: ['TagA', 'TagB', 'TagC'] });
                expect.fail('Expected throw');
            } catch (error: any) {
                // TagA and TagB were already created in Rally before TagC failed
                expect(createdTagNames).to.deep.equal(['TagA', 'TagB']);
                expect(String(error.message)).to.include('TagC');
            }
        });
    });

    describe('3.3 Branch Coverage', () => {
        it('should hydrate array values in relation cache when hydrateRelationValue receives an array', async () => {
            class TaskModel extends RallyEntity {
                static entityType = 'task';
                static relations = {};
            }
            class StoryModel extends RallyEntity {
                static entityType = 'hierarchicalrequirement';
                static relations = {
                    Children: { type: 'hasMany', entity: 'hierarchicalrequirement', foreignKey: 'Children' }
                };
            }

            const client = createMockClient({
                get: async () => ({
                    ObjectID: 1,
                    Children: [
                        { _ref: '/task/10', _type: 'task', ObjectID: 10, Name: 'Child A' },
                        { _ref: '/task/11', _type: 'task', ObjectID: 11, Name: 'Child B' }
                    ]
                })
            });
            const repo = new RallyRepository('hierarchicalrequirement', client, StoryModel, { task: TaskModel }) as any;

            // _hydrateRelationValue with an array value
            const result = repo._hydrateRelationValue(
                [{ _ref: '/task/10', Name: 'T1' }, { _ref: '/task/11', Name: 'T2' }],
                'task',
                {}
            );

            expect(Array.isArray(result)).to.equal(true);
            expect(result).to.have.length(2);
        });

        it('should return raw value from _hydrateRelationValue for a scalar non-object', () => {
            const repo = new RallyRepository('defect', createMockClient(), RallyEntity) as any;
            expect(repo._hydrateRelationValue('some-string', 'user', {})).to.equal('some-string');
            expect(repo._hydrateRelationValue(42, 'user', {})).to.equal(42);
        });

        it('should return raw value from _wrapRelatedEntity when related type is not in registry', () => {
            const repo = new RallyRepository('defect', createMockClient(), RallyEntity, {}) as any;
            const raw = { _ref: '/unknowntype/1', Name: 'Raw' };
            const result = repo._wrapRelatedEntity(raw, 'unknowntype');
            // No model registered, raw object is returned as-is
            expect(result).to.equal(raw);
        });

        it('should normalize Tags with lowercase name property to a ref object during save', async () => {
            let sentData: any;
            const client = createMockClient({
                query: async () => [],
                create: async (type: string, data: any) => {
                    if (type === 'tag') {
                        return { _ref: `/tag/99`, Name: data.Name };
                    }
                    sentData = data;
                    return { ObjectID: '123', ...data };
                }
            });
            const repo = new RallyRepository('defect', client);

            await repo.save({
                Name: 'Test',
                Tags: [{ name: 'LowercaseName' }] // lowercase .name prop
            });

            // The tag should have been looked up by name 'LowercaseName' and resolved to a ref
            expect(sentData.Tags).to.deep.equal([{ _ref: '/tag/99' }]);
        });

        it('should skip undefined items in _normalizeArrayItem', async () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;
            const result = await repo._normalizeArrayItem(undefined, { createTags: true, path: 'Items[0]' });
            expect(result).to.equal(undefined);
        });

        it('should normalize a nested array inside _normalizeArrayItem', async () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;
            // An array inside an array: each element should be normalized
            const result = await repo._normalizeArrayItem([{ _ref: '/user/1' }, { _ref: '/user/2' }], { createTags: true, path: 'Items[0]' });
            expect(Array.isArray(result)).to.equal(true);
            expect(result).to.have.length(2);
        });

        it('should keep null $in items as an is-null match and ignore undefined ones', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;
            expect(repo._buildFieldCondition('State', { $in: [null, undefined] })).to.equal('(State = null)');
        });

        it('should treat a null-only array value as an is-null match', () => {
            const repo = new RallyRepository('defect', createMockClient()) as any;
            expect(repo._buildFieldCondition('State', [null, undefined])).to.equal('(State = null)');
        });
    });
});

describe('RallyRepository write payload regressions', function () {
    this.timeout(5000);

    /** A datasource whose fetch records every write body and echoes a stored defect. */
    function recordingDataSource() {
        const bodies: any[] = [];
        const requests: string[] = [];
        const echo = { ObjectID: 1, _ref: '/defect/1', _type: 'Defect' };
        const ds = new RallyDataSource({
            apiKey: 'k',
            logLevel: 'silent',
            allowCreate: true,
            allowUpdate: true,
            readOnly: false,
            fetch: async (url: any, init?: RequestInit) => {
                requests.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`);
                if (init?.body) {
                    bodies.push(JSON.parse(String(init.body)));
                }
                return new Response(JSON.stringify({
                    QueryResult: { TotalResultCount: 0, Results: [] },
                    CreateResult: { Object: echo, Errors: [], Warnings: [] },
                    OperationResult: { Object: echo, Errors: [], Warnings: [] }
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
        });
        return { ds, bodies, requests };
    }

    const comparableOwner = (defect: Defect) => {
        const ref = defect._data.Owner?._ref as string;
        return ref.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/slm\/webservice\/[^/]+/i, '').split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
    };

    const loadedDefect = () => new Defect({
        ObjectID: 1,
        _ref: '/defect/1',
        _type: 'Defect',
        Name: 'Existing',
        TargetDate: '2026-01-01T00:00:00.000Z',
        Owner: { _ref: '/user/5', _type: 'User' }
    });

    describe('Date values', () => {
        const date = new Date('2026-03-15T10:30:00.000Z');

        it('sends a Date in create() as an ISO 8601 string', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.create({ Name: 'x', TargetDate: date });

            expect(bodies[0].defect).to.deep.equal({ Name: 'x', TargetDate: '2026-03-15T10:30:00.000Z' });
        });

        it('keeps a Date passed to a model constructor and sends it on save()', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = new Defect({ Name: 'x', TargetDate: date });

            expect(defect.TargetDate).to.be.instanceOf(Date);
            await ds.defects.save(defect);

            expect(bodies[0].defect.TargetDate).to.equal('2026-03-15T10:30:00.000Z');
        });

        it('tracks a Date assigned to a loaded entity and sends only that change', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();

            defect.TargetDate = date;
            expect(defect.getChanges()).to.have.keys('TargetDate');
            await ds.defects.save(defect);

            expect(bodies[0].defect).to.deep.equal({ TargetDate: '2026-03-15T10:30:00.000Z' });
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('sends a Date inside an array as an ISO 8601 string', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.create({ Name: 'x', c_ReviewDates: [date] });

            expect(bodies[0].defect.c_ReviewDates).to.deep.equal(['2026-03-15T10:30:00.000Z']);
        });

        it('sends a Date nested in an object as an ISO 8601 string', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.create({ Name: 'x', c_Review: { at: date, by: 'Ana' } });

            expect(bodies[0].defect.c_Review).to.deep.equal({ at: '2026-03-15T10:30:00.000Z', by: 'Ana' });
        });

        it('rejects an invalid Date inside a class instance before creating any tag', async () => {
            const { ds, requests } = recordingDataSource();
            class Review { at = new Date('bad'); }

            await ds.defects.create({ Name: 'x', Tags: ['brand-new'], c_Review: new Review() }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => {
                    expect(error).to.be.instanceOf(RallyValidationError);
                    expect((error as Error).message).to.equal('c_Review.at is an invalid Date');
                }
            );
            expect(requests).to.deep.equal([]);
        });

        it('names the full path of an invalid Date', async () => {
            const { ds } = recordingDataSource();

            for (const [payload, path] of [
                [{ c_Dates: [date, new Date('bad')] }, 'c_Dates[1]'],
                [{ c_Grid: [[date, new Date('bad')]] }, 'c_Grid[0][1]'],
                [{ c_Log: [{ entries: [{ at: new Date('bad') }] }] }, 'c_Log[0].entries[0].at']
            ] as const) {
                await ds.defects.create({ Name: 'x', ...payload }).then(
                    () => expect.fail('create should fail'),
                    (error: unknown) => expect((error as Error).message).to.equal(`${path} is an invalid Date`)
                );
            }
        });

        it('rejects an invalid Date before creating any tag', async () => {
            const { ds, requests } = recordingDataSource();

            await ds.defects.create({ Name: 'x', Tags: ['brand-new'], TargetDate: new Date('bad') }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => {
                    expect(error).to.be.instanceOf(RallyValidationError);
                    expect((error as Error).message).to.include('TargetDate');
                }
            );
            expect(requests).to.deep.equal([]);
        });

        it('rejects an invalid Date instead of sending or dropping it', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.create({ Name: 'x', TargetDate: new Date('not a date') }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => expect(error).to.be.instanceOf(RallyValidationError)
            );
            expect(bodies).to.have.length(0);
        });
    });

    describe('assigning relations on a typed model', () => {
        it('accepts a plain reference and sends it on save()', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();

            defect.Owner = { _ref: '/user/9' };
            await ds.defects.save(defect);

            expect(bodies[0].defect).to.deep.equal({ Owner: { _ref: '/user/9' } });
        });

        it('accepts a loaded entity, keeps it readable and stores only its reference', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();
            const user = new User(
                { ObjectID: 9, _ref: '/user/9', _type: 'User', DisplayName: 'Ana' },
                { dataSource: ds }
            );

            defect.Owner = user;

            expect(defect.Owner).to.equal(user);
            expect(defect._data.Owner).to.deep.equal({ ObjectID: 9, _ref: '/user/9', _type: 'User' });
            await ds.defects.save(defect);
            expect(bodies[0].defect).to.deep.equal({ Owner: { _ref: '/user/9' } });
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('accepts a LazyLink taken from another entity', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();
            const other = new Defect(
                { ObjectID: 2, _ref: '/defect/2', Owner: { _ref: '/user/9', _refObjectName: 'Ana' } },
                { dataSource: ds }
            );
            const link = other.Owner;
            expect(link).to.be.instanceOf(LazyLink);

            defect.Owner = link;

            expect(defect.Owner).to.equal(link);
            await ds.defects.save(defect);
            expect(bodies[0].defect).to.deep.equal({ Owner: { _ref: '/user/9' } });
        });

        it('records null assigned to a relation that had no value', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1' });

            defect.Owner = null;

            expect(defect.getChanges()).to.deep.equal({ Owner: null });
        });

        it('sends a tag object with an empty _ref as given, as before', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.update(1, { Tags: [{ _ref: '' }] });

            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '' }] });
        });

        it('accepts either shape for a relation that does not declare isCollection', () => {
            class Loose extends RallyEntity {
                static override relations = {
                    Owner: { type: 'belongsTo', entity: 'User', foreignKey: 'Owner' },
                    Items: { type: 'hasMany', entity: 'Task', foreignKey: 'Items' }
                };
            }
            const entity = new Loose({ ObjectID: 1 });

            entity.Owner = [{ _ref: '/user/5' }];
            entity.Items = { _ref: '/task/1' };

            expect(entity._data.Owner).to.deep.equal([{ _ref: '/user/5' }]);
            expect(entity._data.Items).to.deep.equal({ _ref: '/task/1' });
        });

        it('compares a ref string as a ref for a relation that does not declare isCollection', () => {
            class Loose extends RallyEntity {
                static override relations = {
                    Owner: { type: 'belongsTo', entity: 'User', foreignKey: 'Owner' }
                };
            }
            const entity = new Loose({ ObjectID: 1, Owner: { _ref: '/user/5' } });

            entity.Owner = '/user/5';

            expect(entity.getChanges()).to.deep.equal({});
            expect(entity._data.Owner).to.deep.equal({ _ref: '/user/5' });
        });

        it('keeps the loaded link readable after the same ref is assigned as a string or object', () => {
            const { ds } = recordingDataSource();
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Owner: { _ref: '/user/5' } }, { dataSource: ds });

            defect.Owner = '/user/5';
            expect(defect.Owner).to.be.instanceOf(LazyLink);

            defect.Owner = { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/user/5' };
            expect(defect.Owner).to.be.instanceOf(LazyLink);
        });

        it('refuses an array of unsaved Tag entities replacing another', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Tags: [new Tag({ Name: 'a' })] });

            expect(() => { defect.Tags = [new Tag({ Name: 'b' })]; }).to.throw(RallyValidationError, 'unsaved entity');
        });

        it('builds the _ref of a custom model from its entityType in canonical lower case', () => {
            class Upper extends RallyEntity {
                static override entityType = 'Defect';
            }
            const defect = loadedDefect();

            defect.Owner = new Upper({ ObjectID: 4 });

            expect(defect._data.Owner).to.deep.equal({ ObjectID: 4, _ref: '/defect/4' });
        });

        it('refuses the wrong shape for a collection or a single relation', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Tags: [] });

            for (const value of ['', null, new Tag({ ObjectID: 3 }), { _ref: '/tag/3' }]) {
                expect(() => { defect.Tags = value as any; }, String(value)).to.throw(RallyValidationError, 'Tags is a collection');
            }
            expect(() => { defect.Owner = [new User({ ObjectID: 5 })]; }).to.throw(RallyValidationError, 'Owner holds a single object');
            expect(defect.getChanges()).to.deep.equal({});

            defect.Tags = [];
            defect.Tags = [{ _ref: '/tag/3' }];
            expect(defect.getChanges()).to.deep.equal({ Tags: [{ _ref: '/tag/3' }] });
        });

        it('keeps a loaded entity readable when a link to the same object is assigned', () => {
            const defect = loadedDefect();
            const loaded = new User({ ObjectID: 5, _ref: '/user/5', _type: 'User', DisplayName: 'Ana' });
            defect._relationCache.set('Owner', loaded); // as eager loading does

            defect.Owner = new LazyLink({ _ref: '/user/5' }, null);

            expect(defect.Owner).to.equal(loaded);
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('stores an assigned LazyLink with its _ref as given', () => {
            const defect = loadedDefect();

            defect.Owner = new LazyLink({ _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/user/9' }, null);

            expect(defect._data.Owner).to.deep.equal({ _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/user/9' });
        });

        it('keeps the letter case of a ref and builds refs in lower case', async () => {
            const { ds, bodies } = recordingDataSource();
            const story = new HierarchicalRequirement({ ObjectID: 6 });

            await ds.defects.update(1, { Requirement: { _ref: '/HierarchicalRequirement/5/' }, c_Story: story });

            expect(bodies[0].defect).to.deep.equal({
                Requirement: { _ref: '/HierarchicalRequirement/5' },
                c_Story: { _ref: '/hierarchicalrequirement/6' }
            });
        });

        it('names the field path of an unsaved entity and of a bad LazyLink', async () => {
            const { ds } = recordingDataSource();
            const defect = loadedDefect();

            await ds.defects.create({ Name: 'x', c_Info: { Owner: new User({ DisplayName: 'n' }) } }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => expect((error as Error).message).to.equal('c_Info.Owner is an unsaved entity: it has no valid _ref or ObjectID')
            );
            expect(() => { defect.Owner = new User({}); }).to.throw('Owner is an unsaved entity: it has no valid _ref or ObjectID');
            expect(() => { defect.Owner = new LazyLink({ _ref: '/defect/1/Tasks' }, null); }).to.throw('is a collection');
            expect(() => { defect.Owner = new LazyLink({ _ref: 'garbage' }, null); }).to.throw('is not a Rally object ref');
        });

        it('clears a relation with null', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();

            defect.Owner = null;
            await ds.defects.save(defect);

            expect(bodies[0].defect).to.deep.equal({ Owner: null });
        });

        it('accepts an array of loaded entities for a collection relation', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();
            const tag = new Tag({ ObjectID: 3, _ref: '/tag/3', _type: 'Tag', Name: 'ui' }, { dataSource: ds });

            defect.Tags = [tag];

            expect(defect._data.Tags).to.deep.equal([{ ObjectID: 3, _ref: '/tag/3', _type: 'Tag' }]);
            await ds.defects.save(defect);
            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/tag/3' }] });
        });

        it('lets a later relationship load replace an assigned entity', () => {
            const defect = loadedDefect();
            defect.Owner = new User({ ObjectID: 9, _ref: '/user/9', _type: 'User' });
            const loader = new RelationshipLoader(createMockClient() as any) as any;

            loader._setRelationshipValue(defect, 'Owner', { _ref: '/user/11', _type: 'User' });

            expect(defect.Owner._ref).to.equal('/user/11');
        });

        it('does not mark a relation changed when it is reassigned the same reference', () => {
            const { ds } = recordingDataSource();
            const defect = new Defect(
                { ObjectID: 1, _ref: '/defect/1', Owner: { _ref: '/user/5' } },
                { dataSource: ds }
            );

            const owner = defect.Owner;
            defect.Owner = owner;
            expect(defect.getChanges()).to.deep.equal({});

            defect.Owner = { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/User/5' };
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('references a loaded entity that has an ObjectID but no _ref', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();

            defect.Owner = new User({ ObjectID: 9, DisplayName: 'Ana' });
            await ds.defects.save(defect);

            expect(bodies[0].defect).to.deep.equal({ Owner: { _ref: '/user/9' } });
        });

        it('sends tags given as entities or objects with only an ObjectID', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();

            defect.Tags = [new Tag({ ObjectID: 3, Name: 'ui' })];
            await ds.defects.save(defect);
            await ds.defects.update(1, { Tags: [{ ObjectID: 4 }] });

            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/tag/3' }] });
            expect(bodies[1].defect).to.deep.equal({ Tags: [{ _ref: '/tag/4' }] });
        });

        it('is not a change when the committed reference is assigned back', () => {
            const defect = loadedDefect();

            defect.Owner = { _ref: '/user/9' };
            defect.Owner = 'https://rally1.rallydev.com/slm/webservice/v2.0/User/5';
            expect(defect.getChanges()).to.deep.equal({});

            defect.Owner = { _ref: '/user/9' };
            defect.Owner = new User({ ObjectID: 5, _ref: '/user/5', _type: 'User' });
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('is not a change when a string ref equal to the current one is assigned', () => {
            const defect = loadedDefect();

            defect.Owner = '/user/5';

            expect(defect.getChanges()).to.deep.equal({});
        });

        it('keeps eager-loaded collection entities when the same array is reassigned', () => {
            const defect = loadedDefect();
            const task = new Task({ ObjectID: 4, _ref: '/task/4', _type: 'Task' });
            const loader = new RelationshipLoader(createMockClient() as any) as any;
            loader._setRelationshipValue(defect, 'Tasks', [task]);

            const tasks = defect.Tasks;
            defect.Tasks = tasks;

            expect(defect.Tasks?.[0]).to.equal(task);
        });

        it('stores no undefined keys for an assigned LazyLink', () => {
            const defect = loadedDefect();

            defect.Owner = new LazyLink({ _ref: '/user/9' }, null);

            expect(defect._data.Owner).to.deep.equal({ _ref: '/user/9' });
        });

        it('builds the _ref of an entity whose _ref is null', () => {
            const defect = loadedDefect();

            defect.Owner = new User({ ObjectID: 9, _ref: null } as any);

            expect(defect._data.Owner).to.deep.equal({ ObjectID: 9, _ref: '/user/9' });
        });

        it('refuses an entity whose ObjectID is null or empty and has no _ref', () => {
            const defect = loadedDefect();

            expect(() => { defect.Owner = new User({ ObjectID: null } as any); }).to.throw(RallyValidationError);
            expect(() => { defect.Owner = new User({ ObjectID: '' }); }).to.throw(RallyValidationError);
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('drops the cached entity when the relation is replaced through setCustomField', () => {
            const defect = loadedDefect();
            defect.Owner = new User({ ObjectID: 9, _ref: '/user/9' });

            defect.setCustomField('Owner', { _ref: '/user/8' });

            expect(defect.Owner._ref).to.equal('/user/8');
        });

        it('drops the cached entity when the relation is replaced through setCustomFields', () => {
            const defect = loadedDefect();
            defect.Owner = new User({ ObjectID: 9, _ref: '/user/9' });

            defect.setCustomFields({ Owner: { _ref: '/user/8' } });

            expect(defect.Owner._ref).to.equal('/user/8');
        });

        it('keeps hydrated collection entities when the same array is reassigned', () => {
            const repo = new RallyRepository('defect', createMockClient(), Defect as any, { tag: Tag } as any) as any;
            const defect = new Defect({
                ObjectID: 1,
                _ref: '/defect/1',
                Tags: [{ ObjectID: 3, _ref: '/tag/3', _type: 'Tag', Name: 'ui' }]
            });
            repo._hydrateEntityRelations(defect, { Tags: { children: {} } });
            const tags = defect.Tags as any[];
            expect(tags[0]).to.be.instanceOf(RallyEntity);

            defect.Tags = tags;

            expect(defect.Tags?.[0]).to.equal(tags[0]);
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('treats equivalent forms of the same ref as no change', () => {
            const { ds } = recordingDataSource();
            const defect = new Defect({
                ObjectID: 1,
                _ref: '/defect/1',
                Owner: { _ref: '/user/5' },
                Tasks: { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/Defect/1/Tasks', Count: 2 }
            }, { dataSource: ds });

            const tasks = defect.Tasks;
            defect.Tasks = tasks;
            expect(defect.getChanges()).to.deep.equal({});

            // Each form is checked on its own: assigning one that is not recognised would be
            // hidden by a later one restoring the committed ref.
            for (const form of [
                '/user/5/?fetch=true',
                '/user/5/',
                '/slm/webservice/v2.0/User/5',
                'https://rally1.rallydev.com/SLM/WEBSERVICE/V2.0/USER/5',
                { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/user/5?fetch=Name' }
            ]) {
                defect.Owner = form;
                expect(defect.getChanges(), JSON.stringify(form)).to.deep.equal({});
                expect(defect._data.Owner).to.deep.equal({ _ref: '/user/5' });
            }
        });

        it('treats the same refs in a different order as a change', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Tags: [{ _ref: '/tag/1' }, { _ref: '/tag/2' }] });

            defect.Tags = [{ _ref: '/tag/2' }, { _ref: '/tag/1' }];

            expect(defect.getChanges()).to.have.keys('Tags');
        });

        it('returns an entity assigned over a plain reference to the same object', () => {
            const defect = loadedDefect();
            const user = new User({ ObjectID: 9, _ref: '/user/9', _type: 'User' });
            defect.Owner = { _ref: '/user/9' };

            defect.Owner = user;

            expect(defect.Owner).to.equal(user);
        });

        it('treats a same-length array with one different ref as a change', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Tags: [{ _ref: '/tag/1' }, { _ref: '/tag/2' }] });

            defect.Tags = [{ _ref: '/tag/1' }, { _ref: '/tag/3' }];

            expect(defect.getChanges()).to.deep.equal({ Tags: [{ _ref: '/tag/1' }, { _ref: '/tag/3' }] });
        });

        it('is not a change when the committed ref comes back as an entity without _ref', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Owner: '/user/5' });

            defect.Owner = { _ref: '/user/9' };
            defect.Owner = new User({ ObjectID: 5 });

            expect(defect.getChanges()).to.deep.equal({});
        });

        it('is not a change when an entity without _ref held by the relation is reassigned', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Owner: new User({ ObjectID: 5 }) });

            const owner = defect.Owner;
            defect.Owner = owner;

            expect(defect.getChanges()).to.deep.equal({});
        });

        it('accepts an entity whose _ref has a trailing slash', () => {
            const defect = loadedDefect();

            defect.Owner = new User({ ObjectID: 9, _ref: '/user/9/' });

            expect(defect._data.Owner._ref).to.equal('/user/9/');
        });

        it('keeps only the ObjectID of a custom model whose type cannot form a ref', async () => {
            class MyType extends RallyEntity {
                static override entityType = 'my_type';
            }
            const { ds, bodies } = recordingDataSource();

            await ds.defects.create({ Name: 'x', c_Link: new MyType({ ObjectID: 5 }) });
            const defect = loadedDefect();
            defect.Owner = new MyType({ ObjectID: 5 });

            expect(bodies[0].defect).to.deep.equal({ Name: 'x', c_Link: { ObjectID: 5 } });
            expect(defect._data.Owner).to.deep.equal({ ObjectID: 5 });
        });

        it('names the array position of an unsaved entity assigned to a collection', () => {
            const defect = loadedDefect();

            expect(() => { defect.Tags = [new Tag({ ObjectID: 3 }), new Tag({})]; }).to.throw(RallyValidationError, 'Tags[1]');
        });

        it('stops returning an assigned entity once a different plain reference replaces it', () => {
            const defect = loadedDefect();
            defect.Owner = new User({ ObjectID: 9, _ref: '/user/9', _type: 'User' });

            defect.Owner = { _ref: '/user/8' };

            expect(defect.Owner).to.deep.equal({ _ref: '/user/8' });
        });

        it('copies an assigned LazyLink, so later changes to the link do not reach the entity', () => {
            const defect = loadedDefect();
            const link = new LazyLink({ _ref: '/user/9', Profile: { Title: 'Dev' } }, null);

            defect.Owner = link;
            link.Profile.Title = 'Changed';

            expect(defect._data.Owner).to.deep.equal({ _ref: '/user/9', Profile: { Title: 'Dev' } });
        });

        it('builds the _ref of an entity whose _ref is not a Rally ref', () => {
            const defect = loadedDefect();

            defect.Owner = new User({ ObjectID: 9, _ref: 'not-a-ref' } as any);

            expect(defect._data.Owner).to.deep.equal({ ObjectID: 9, _ref: '/user/9' });
        });

        it('writes tag refs given as objects as references', async () => {
            const { ds, bodies, requests } = recordingDataSource();
            const defect = loadedDefect();

            defect.Tags = [{ _ref: '/tag/3' }, { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/tag/4' }];
            await ds.defects.save(defect);

            expect(requests.filter(request => request.toLowerCase().includes('/tag'))).to.deep.equal([]);
            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/tag/3' }, { _ref: '/tag/4' }] });
        });

        it('treats a tag string shaped like a ref as a name in the setter too', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Tags: [{ _ref: '/tag/3' }] });

            defect.Tags = ['https://example.org/tag/3'];

            expect(defect.getChanges()).to.deep.equal({ Tags: ['https://example.org/tag/3'] });
        });

        it('refuses a nested array in a collection', () => {
            const defect = loadedDefect();

            expect(() => { defect.Tags = [[new Tag({ ObjectID: 3 })]] as any; }).to.throw(RallyValidationError, 'Tags[0] is an array');
        });

        it('sends each tag once whatever the form it is given in', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.update(1, { Tags: [
                { _ref: '/Tag/3' },
                { _ref: '/tag/3' },
                { ObjectID: 3 },
                new Tag({ ObjectID: 3 }),
                { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/tag/3' },
                { _ref: '', ObjectID: 4 }
            ] });

            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/Tag/3' }, { _ref: '/tag/4' }] });
        });

        it('writes refs with a trailing slash or query string in canonical form', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();

            defect.Owner = { _ref: '/user/2/' };
            await ds.defects.save(defect);
            await ds.defects.update(1, { Tags: [{ _ref: '/tag/3/' }, { _ref: '/tag/4?fetch=Name' }] });

            expect(bodies[0].defect).to.deep.equal({ Owner: { _ref: '/user/2' } });
            expect(bodies[1].defect).to.deep.equal({ Tags: [{ _ref: '/tag/3' }, { _ref: '/tag/4' }] });
        });

        it('writes an entity in a custom field exactly as a relation would reference it', async () => {
            const { ds, bodies } = recordingDataSource();

            const viaRelation = loadedDefect();
            viaRelation.Owner = new User({ ObjectID: 2 });
            await ds.defects.save(viaRelation);
            expect(bodies.shift().defect).to.deep.equal({ Owner: { _ref: '/user/2' } });

            await ds.defects.create({
                Name: 'x',
                c_Reviewer: new User({ ObjectID: 2 }),
                c_Backup: new User({ ObjectID: 3, _ref: '/user/3/Tasks' } as any)
            });

            expect(bodies[0].defect).to.deep.equal({
                Name: 'x',
                c_Reviewer: { _ref: '/user/2' },
                c_Backup: { _ref: '/user/3' }
            });
            await ds.defects.create({ Name: 'x', c_Reviewer: new User({ ObjectID: 'abc' } as any) }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => expect(error).to.be.instanceOf(RallyValidationError)
            );
        });

        it('writes Tag entities by reference when saved and by name when not', async () => {
            const tagQueries: string[] = [];
            const bodies: any[] = [];
            const ds = new RallyDataSource({
                apiKey: 'k',
                logLevel: 'silent',
                allowUpdate: true,
                readOnly: false,
                fetch: async (url: any, init?: RequestInit) => {
                    const parsed = new URL(String(url));
                    if (init?.body) {
                        bodies.push(JSON.parse(String(init.body)));
                    }
                    if (parsed.pathname.toLowerCase().endsWith('/tag')) {
                        tagQueries.push(parsed.searchParams.get('query') ?? '');
                        return new Response(JSON.stringify({
                            QueryResult: { TotalResultCount: 1, Results: [{ ObjectID: 7, _ref: '/tag/7', Name: '/tag/9' }] }
                        }), { status: 200 });
                    }
                    return new Response(JSON.stringify({
                        OperationResult: { Object: { ObjectID: 1, _ref: '/defect/1' }, Errors: [], Warnings: [] }
                    }), { status: 200 });
                }
            });

            await ds.defects.update(1, { Tags: [new Tag({ ObjectID: 3, Name: 'ui' }), new Tag({ Name: '/tag/9' })] });

            expect(tagQueries).to.have.length(1);
            expect(tagQueries[0]).to.include('"/tag/9"');
            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/tag/3' }, { _ref: '/tag/7' }] });
            await ds.defects.update(1, { Tags: [new Tag({})] }).then(
                () => expect.fail('update should fail'),
                (error: unknown) => expect((error as Error).message).to.include('Tags[0]')
            );
        });

        it('resolves a tag object whose Name looks like a ref by name', async () => {
            const tagQueries: string[] = [];
            const bodies: any[] = [];
            const ds = new RallyDataSource({
                apiKey: 'k',
                logLevel: 'silent',
                allowUpdate: true,
                readOnly: false,
                fetch: async (url: any, init?: RequestInit) => {
                    const parsed = new URL(String(url));
                    if (init?.body) {
                        bodies.push(JSON.parse(String(init.body)));
                    }
                    if (parsed.pathname.toLowerCase().endsWith('/tag')) {
                        tagQueries.push(parsed.searchParams.get('query') ?? '');
                        return new Response(JSON.stringify({
                            QueryResult: { TotalResultCount: 1, Results: [{ ObjectID: 8, _ref: '/tag/8', Name: '/tag/3' }] }
                        }), { status: 200 });
                    }
                    return new Response(JSON.stringify({
                        OperationResult: { Object: { ObjectID: 1, _ref: '/defect/1' }, Errors: [], Warnings: [] }
                    }), { status: 200 });
                }
            });

            await ds.defects.update(1, { Tags: [{ Name: '/tag/3' }] });

            expect(tagQueries[0]).to.include('"/tag/3"');
            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/tag/8' }] });
        });

        it('copies, not shares, the data of an entity given to a model constructor', () => {
            const source = loadedDefect();

            const copy = new Defect(source);
            copy.Name = 'Changed';

            expect(source.Name).to.equal('Existing');
            expect(source.getChanges()).to.deep.equal({});
            expect(copy._data).to.not.equal(source._data);
        });

        it('creates from an entity using its data only, without its datasource', async () => {
            const { ds, bodies } = recordingDataSource();
            const draft = new Defect({ Name: 'Draft', Owner: { _ref: '/user/5' } }, { dataSource: ds });

            await ds.defects.create(draft);

            expect(bodies[0].defect).to.deep.equal({ Name: 'Draft', Owner: { _ref: '/user/5' } });
        });

        it('keeps every string in Tags as a tag name, as before, even one shaped like a ref', async () => {
            const { ds } = recordingDataSource();
            const repo = ds.defects as any;

            const normalized = await repo._normalizeTags(
                [
                    'https://docs.example.com/tag/5',
                    '/tag/8',
                    'https://rally1.rallydev.com/slm/webservice/v2.0/tag/9',
                    null,
                    3
                ],
                { createTags: false, path: 'Tags' }
            );

            expect(normalized).to.deep.equal([
                { Name: 'https://docs.example.com/tag/5' },
                { Name: '/tag/8' },
                { Name: 'https://rally1.rallydev.com/slm/webservice/v2.0/tag/9' }
            ]);
        });

        it('sends a tag object with a _ref by its ref alone, without looking up its Name', async () => {
            const { ds, bodies, requests } = recordingDataSource();

            await ds.defects.update(1, { Tags: [{ _ref: '/tag/5', Name: 'urgent' }, { _ref: 'https://rally1.rallydev.com/slm/webservice/v2.0/tag/abc' }] });

            expect(requests.filter(request => request.toLowerCase().includes('/tag'))).to.deep.equal([]);
            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/tag/5' }, { _ref: '/tag/abc' }] });
        });

        it('treats a ref-like string whose type is not a Rally type pattern as a tag name', async () => {
            const { ds } = recordingDataSource();
            const repo = ds.defects as any;

            const normalized = await repo._normalizeTags(['/my-tag/5'], { createTags: false, path: 'Tags' });

            expect(normalized).to.deep.equal([{ Name: '/my-tag/5' }]);
        });

        it('resolves an unsaved Tag entity named through lowercase name, and refuses saved non-tag entities', async () => {
            const { ds } = recordingDataSource();
            const repo = ds.defects as any;

            expect(await repo._normalizeTags([new Tag({ name: 'urgent' } as any)], { createTags: false, path: 'Tags' }))
                .to.deep.equal([{ Name: 'urgent' }]);
            await repo._normalizeTags([new Tag({ ObjectID: 3 }), new User({ ObjectID: 5 })], { createTags: false, path: 'Tags' }).then(
                () => expect.fail('should throw'),
                (error: unknown) => expect((error as Error).message).to.equal('Tags[1] is a ref to /user/5, not to a tag')
            );
        });

        it('keeps strings shaped like refs to other types as tag names, as before', async () => {
            const { ds } = recordingDataSource();
            const repo = ds.defects as any;

            const normalized = await repo._normalizeTags([
                '/2024/1',
                '/user/5',
                '/defect/1/Tags',
                'see http://x.test/slm/webservice/v2.0/tag/701',
                '//example.com/tag/5'
            ], { createTags: false, path: 'Tags' });

            expect(normalized).to.deep.equal([
                { Name: '/2024/1' },
                { Name: '/user/5' },
                { Name: '/defect/1/Tags' },
                { Name: 'see http://x.test/slm/webservice/v2.0/tag/701' },
                { Name: '//example.com/tag/5' }
            ]);
        });

        it('normalizes every kind of Tags item', async () => {
            const { ds } = recordingDataSource();
            const repo = ds.defects as any;

            const normalized = await repo._normalizeTags([
                new Tag({ _ref: '/tag/3', Name: 'saved by ref' }),
                new Tag({ _ref: '/tag/6/', Name: 'saved, odd ref' }),
                new RallyEntity({ ObjectID: 4 }),
                { _ref: 'garbage' },
                { _ref: 'junk' },
                { Name: 5 }
            ], { createTags: false, path: 'Tags' });

            expect(normalized).to.deep.equal([
                { _ref: '/tag/3' },
                { _ref: '/tag/6' },
                { _ref: '/tag/4' },
                { _ref: 'garbage' },
                { _ref: 'junk' },
                { Name: '5' }
            ]);
            expect(await repo._normalizeTags([new Tag({ Name: 5 } as any)], { createTags: false, path: 'Tags' }))
                .to.deep.equal([{ Name: '5' }]);
            for (const unsaved of [new Tag({ Name: '' })]) {
                await repo._normalizeTags([unsaved], { createTags: false, path: 'Tags' }).then(
                    () => expect.fail('should throw'),
                    (error: unknown) => expect(error).to.be.instanceOf(RallyValidationError)
                );
            }
        });

        it('resolves tags nested in a field when the payload is valid', async () => {
            const tagCreates: unknown[] = [];
            const bodies: any[] = [];
            const ds = new RallyDataSource({
                apiKey: 'k',
                logLevel: 'silent',
                allowCreate: true,
                readOnly: false,
                fetch: async (url: any, init?: RequestInit) => {
                    const path = new URL(String(url)).pathname.toLowerCase();
                    if (path.endsWith('/tag')) {
                        return new Response(JSON.stringify({ QueryResult: { TotalResultCount: 0, Results: [] } }), { status: 200 });
                    }
                    if (path.includes('/tag/create')) {
                        tagCreates.push(JSON.parse(String(init?.body)));
                        return new Response(JSON.stringify({ CreateResult: { Object: { ObjectID: 60, _ref: '/tag/60', Name: 'brand-new' }, Errors: [], Warnings: [] } }), { status: 200 });
                    }
                    bodies.push(JSON.parse(String(init?.body)));
                    return new Response(JSON.stringify({ CreateResult: { Object: { ObjectID: 1, _ref: '/defect/1' }, Errors: [], Warnings: [] } }), { status: 200 });
                }
            });

            await ds.defects.create({ Name: 'x', c_Meta: { Tags: ['brand-new'] }, c_When: new Date(0) });

            expect(tagCreates).to.have.length(1);
            expect(bodies[0].defect.c_Meta).to.deep.equal({ Tags: [{ _ref: '/tag/60' }] });
        });

        it('rejects an invalid Date before resolving tags nested in a field', async () => {
            const { ds, requests } = recordingDataSource();

            await ds.defects.create({ Name: 'x', c_Meta: { Tags: ['brand-new'] }, c_When: new Date('bad') }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => expect(error).to.be.instanceOf(RallyValidationError)
            );
            expect(requests).to.deep.equal([]);
        });

        it('normalizes Tags under any letter case of the key, and keeps a ref and a name resolving to another tag', async () => {
            const tagQueries: string[] = [];
            const bodies: any[] = [];
            const ds = new RallyDataSource({
                apiKey: 'k',
                logLevel: 'silent',
                allowUpdate: true,
                readOnly: false,
                fetch: async (url: any, init?: RequestInit) => {
                    const parsed = new URL(String(url));
                    if (init?.body) {
                        bodies.push(JSON.parse(String(init.body)));
                    }
                    if (parsed.pathname.toLowerCase().endsWith('/tag')) {
                        tagQueries.push(parsed.searchParams.get('query') ?? '');
                        return new Response(JSON.stringify({
                            QueryResult: { TotalResultCount: 1, Results: [{ ObjectID: 8, _ref: '/tag/8', Name: '/tag/3' }] }
                        }), { status: 200 });
                    }
                    return new Response(JSON.stringify({
                        OperationResult: { Object: { ObjectID: 1, _ref: '/defect/1' }, Errors: [], Warnings: [] }
                    }), { status: 200 });
                }
            });

            await ds.defects.update(1, { tags: [{ _ref: '/tag/3' }, { Name: '/tag/3' }] });

            expect(bodies[0].defect).to.deep.equal({ tags: [{ _ref: '/tag/3' }, { _ref: '/tag/8' }] });
        });

        it('still drops a relation given a collection ref', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.update(1, { Name: 'x', Owner: { _ref: '/user/2/Tasks' } });

            expect(bodies[0].defect).to.deep.equal({ Name: 'x' });
        });

        it('reads each payload value once, even with tags to resolve', async () => {
            let reads = 0;
            const review = { get at() { reads += 1; return new Date('2026-03-15T00:00:00.000Z'); } };

            const tagId = { value: 0 };
            const resolving = new RallyDataSource({
                apiKey: 'k',
                logLevel: 'silent',
                allowCreate: true,
                readOnly: false,
                fetch: async (url: any) => {
                    const path = new URL(String(url)).pathname.toLowerCase();
                    if (path.endsWith('/tag')) {
                        return new Response(JSON.stringify({ QueryResult: { TotalResultCount: 0, Results: [] } }), { status: 200 });
                    }
                    const created = path.includes('/tag/')
                        ? { ObjectID: (tagId.value = 50), _ref: '/tag/50', Name: 'brand-new' }
                        : { ObjectID: 1, _ref: '/defect/1' };
                    return new Response(JSON.stringify({ CreateResult: { Object: created, Errors: [], Warnings: [] } }), { status: 200 });
                }
            });
            await resolving.defects.create({ Name: 'x', Tags: ['brand-new'], c_Review: review });

            expect(tagId.value).to.equal(50);
            expect(reads).to.equal(1);
        });

        it('treats a tag name differing only in case as a change', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Tags: ['ui'] });

            defect.Tags = ['UI'];

            expect(defect.getChanges()).to.deep.equal({ Tags: ['UI'] });
        });

        it('refuses an entity whose ObjectID is not a positive integer and has no _ref', () => {
            const defect = loadedDefect();

            for (const ObjectID of ['abc', 0, -1, 1.5, '0', '007']) {
                expect(() => { defect.Owner = new User({ ObjectID } as any); }, String(ObjectID)).to.throw(RallyValidationError);
            }
            defect.Owner = new User({ ObjectID: '9' } as any);
            expect(defect._data.Owner).to.deep.equal({ ObjectID: '9', _ref: '/user/9' });
        });

        it('stores every reference field of an assigned entity, and only those', () => {
            const defect = loadedDefect();

            defect.Owner = new User({
                ObjectID: 9,
                _ref: '/user/9',
                _type: 'User',
                _refObjectName: 'Ana',
                _refObjectUUID: 'uuid-9',
                DisplayName: 'Ana',
                EmailAddress: ''
            } as any);
            expect(defect._data.Owner).to.deep.equal({
                ObjectID: 9, _ref: '/user/9', _type: 'User', _refObjectName: 'Ana', _refObjectUUID: 'uuid-9'
            });

            defect.Owner = new User({ ObjectID: 8, _ref: '/user/8', _refObjectName: '', _type: null } as any);
            expect(defect._data.Owner).to.deep.equal({ ObjectID: 8, _ref: '/user/8' });
        });

        it('keeps only the ObjectID of a base entity whose _ref is not a Rally ref', () => {
            const defect = loadedDefect();

            defect.Owner = new RallyEntity({ ObjectID: 9, _ref: 'not-a-ref' });

            expect(defect._data.Owner).to.deep.equal({ ObjectID: 9 });
        });

        it('leaves the stored reference as it is when an entity for the same object is assigned', () => {
            const defect = loadedDefect();
            defect.Owner = { _ref: '/user/9' };

            defect.Owner = new User({ ObjectID: 9, _ref: '/user/9', _type: 'User' });
            expect(defect._data.Owner).to.deep.equal({ _ref: '/user/9' });

            // An entity without _ref only matches once its reference is built.
            defect.Owner = new User({ ObjectID: 9 });
            expect(defect._data.Owner).to.deep.equal({ _ref: '/user/9' });
        });

        it('accepts a LazyLink whose ref has a trailing slash, query string or WSAPI prefix', () => {
            const defect = loadedDefect();

            for (const ref of ['/user/9/', '/user/9?fetch=Name', 'https://rally1.rallydev.com/SLM/WEBSERVICE/v2.0/user/9']) {
                defect.Owner = new LazyLink({ _ref: ref }, null);
                expect(comparableOwner(defect), ref).to.equal('/user/9');
            }
            expect(() => { defect.Owner = new LazyLink({ _ref: 'garbage' }, null); }).to.throw(RallyValidationError, 'not a Rally object ref');
        });

        it('restores a copy of the committed reference, so later in-place edits are still seen', () => {
            const defect = loadedDefect();
            defect.Owner = { _ref: '/user/9' };
            defect.Owner = { _ref: '/user/5' };

            defect._data.Owner._refObjectName = 'Edited';

            expect(defect.getChanges()).to.have.keys('Owner');
            expect(defect._originalSnapshot.Owner).to.deep.equal({ _ref: '/user/5', _type: 'User' });
        });

        it('treats a longer array that starts with the current refs as a change', () => {
            const defect = new Defect({ ObjectID: 1, _ref: '/defect/1', Tags: [{ _ref: '/tag/1' }] });

            defect.Tags = [{ _ref: '/tag/1' }, { _ref: '/tag/2' }];

            expect(defect.getChanges()).to.deep.equal({ Tags: [{ _ref: '/tag/1' }, { _ref: '/tag/2' }] });
        });

        it('writes entities inside arrays by reference and refuses unsaved ones', async () => {
            const { ds, bodies, requests } = recordingDataSource();
            const saved = new User({ ObjectID: 9, _ref: '/user/9' }, { dataSource: ds });

            await ds.defects.create({ Name: 'x', c_Reviewers: [saved, { _ref: '/user/8' }, new Defect({ ObjectID: 7 })] });
            expect(bodies[0].defect).to.deep.equal({
                Name: 'x',
                c_Reviewers: [{ _ref: '/user/9' }, { _ref: '/user/8' }, { _ref: '/defect/7' }]
            });

            await ds.defects.create({ Name: 'x', c_Reviewers: [new User({ DisplayName: 'n' }, { dataSource: ds })] }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => expect((error as Error).message).to.include('c_Reviewers[0]')
            );
            expect(requests).to.have.length(1);
        });

        it('still resolves a tag given with both a Name and an ObjectID by name', async () => {
            const bodies: any[] = [];
            const tagQueries: string[] = [];
            const ds = new RallyDataSource({
                apiKey: 'k',
                logLevel: 'silent',
                allowUpdate: true,
                readOnly: false,
                fetch: async (url: any, init?: RequestInit) => {
                    const parsed = new URL(String(url));
                    if (init?.body) {
                        bodies.push(JSON.parse(String(init.body)));
                    }
                    if (parsed.pathname.toLowerCase().endsWith('/tag')) {
                        tagQueries.push(parsed.searchParams.get('query') ?? '');
                        return new Response(JSON.stringify({
                            QueryResult: { TotalResultCount: 1, Results: [{ ObjectID: 7, _ref: '/tag/7', Name: 'ui' }] }
                        }), { status: 200 });
                    }
                    return new Response(JSON.stringify({
                        OperationResult: { Object: { ObjectID: 1, _ref: '/defect/1' }, Errors: [], Warnings: [] }
                    }), { status: 200 });
                }
            });

            await ds.defects.update(1, { Tags: [{ ObjectID: 3, Name: 'ui' }] });

            expect(tagQueries.join(' ')).to.include('"ui"');
            expect(bodies[0].defect).to.deep.equal({ Tags: [{ _ref: '/tag/7' }] });
        });

        it('does not turn an invalid tag ObjectID into a reference', async () => {
            const { ds, bodies } = recordingDataSource();

            await ds.defects.update(1, { Name: 'x', Tags: [{ ObjectID: 0 }, { ObjectID: 'abc' }] });

            expect(bodies[0].defect).to.deep.equal({ Name: 'x' });
        });

        it('refuses a collection LazyLink or an empty one, which could not be written', () => {
            const { ds } = recordingDataSource();
            const source = new Defect(
                { ObjectID: 2, _ref: '/defect/2', Tags: { _ref: '/defect/2/Tags', Count: 2 } },
                { dataSource: ds }
            );
            const defect = loadedDefect();

            expect(() => { defect.Tags = source.Tags; }).to.throw(RallyValidationError, 'collection');
            expect(() => { defect.Owner = new LazyLink({}, ds); }).to.throw(RallyValidationError);
            expect(defect.getChanges()).to.deep.equal({});
        });

        it('writes a loaded entity in a custom field as its reference, without its datasource', async () => {
            const { ds, bodies } = recordingDataSource();
            const defect = loadedDefect();
            const user = new User({ ObjectID: 9, _ref: '/user/9', _type: 'User' }, { dataSource: ds });

            defect.c_Reviewer = user;
            defect.setCustomField('Owner', user);
            await ds.defects.save(defect);

            expect(bodies[0].defect).to.deep.equal({ Owner: { _ref: '/user/9' }, c_Reviewer: { _ref: '/user/9' } });
            expect(JSON.stringify(bodies[0])).to.not.include('apiKey');
        });

        it('refuses to write an unsaved entity placed in a custom field', async () => {
            const { ds, requests } = recordingDataSource();

            await ds.defects.create({ Name: 'x', c_Reviewer: new User({ DisplayName: 'Nobody' }) }).then(
                () => expect.fail('create should fail'),
                (error: unknown) => expect((error as Error).message).to.include('c_Reviewer')
            );
            expect(requests).to.deep.equal([]);
        });

        it('keeps a loaded relation unchanged across commit()', () => {
            const defect = loadedDefect();
            const loader = new RelationshipLoader(createMockClient() as any) as any;
            loader._setRelationshipValue(defect, 'Owner', new User({ ObjectID: 5, _ref: '/user/5', _type: 'User' }));

            defect.commit();

            expect(defect.getChanges()).to.deep.equal({});
        });

        it('refuses an unsaved entity, which has no reference to send', () => {
            const defect = loadedDefect();

            expect(() => { defect.Owner = new User({ DisplayName: 'Nobody' }); })
                .to.throw(RallyValidationError, 'unsaved entity');
        });
    });
});

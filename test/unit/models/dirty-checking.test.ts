import { expect } from 'chai';
import { RallyEntity } from '../../../src/models/base-entity.js';

describe('RallyEntity Dirty Checking', () => {
    it('should detect no changes initially', () => {
        const entity = new RallyEntity({ Name: 'Test', State: 'Open' });
        expect(entity.getChanges()).to.deep.equal({});
    });

    it('should detect simple property change', () => {
        const entity = new RallyEntity({ Name: 'Test', State: 'Open' });
        entity.Name = 'New Name';
        expect(entity.getChanges()).to.deep.equal({ Name: 'New Name' });
    });

    it('should not report change if value is same', () => {
        const entity = new RallyEntity({ Name: 'Test', State: 'Open' });
        entity.Name = 'Test';
        expect(entity.getChanges()).to.deep.equal({});
    });

    it('should commit changes', () => {
        const entity = new RallyEntity({ Name: 'Test', State: 'Open' });
        entity.Name = 'New Name';
        expect(entity.getChanges()).to.deep.equal({ Name: 'New Name' });

        entity.commit();
        expect(entity.getChanges()).to.deep.equal({});
        expect(entity.Name).to.equal('New Name');
    });

    it('should handle object comparisons', () => {
        const project = { _ref: '/project/1', Name: 'P1' };
        const entity = new RallyEntity({ Name: 'Test', Project: project });

        entity.Project = { _ref: '/project/1', Name: 'P1' };
        expect(entity.getChanges()).to.deep.equal({});

        entity.Project = { _ref: '/project/2', Name: 'P2' };
        expect(entity.getChanges()).to.deep.equal({ Project: { _ref: '/project/2', Name: 'P2' } });
    });

    it('should detect nested object and array mutations', () => {
        const entity = new RallyEntity({
            Settings: { mode: 'safe', flags: ['a'] },
            Items: [{ ObjectID: 1, Name: 'Original' }]
        });

        entity.Settings.mode = 'strict';
        entity.Settings.flags.push('b');
        entity.Items[0].Name = 'Updated';

        expect(entity.getChanges()).to.deep.equal({
            Settings: { mode: 'strict', flags: ['a', 'b'] },
            Items: [{ ObjectID: 1, Name: 'Updated' }]
        });
    });
});

describe('RallyEntity Date values', () => {
    it('keeps a Date through construction, toJSON and commit', () => {
        const date = new Date('2026-03-15T10:30:00.000Z');
        const entity = new RallyEntity({ TargetDate: date });

        expect(entity.TargetDate).to.be.instanceOf(Date);
        expect(entity.TargetDate.getTime()).to.equal(date.getTime());
        expect(entity.toJSON().TargetDate).to.be.instanceOf(Date);
        expect(entity.toJSON().TargetDate.getTime()).to.equal(date.getTime());
        entity.commit();
        expect(entity._originalSnapshot.TargetDate).to.be.instanceOf(Date);
        expect(entity._originalSnapshot.TargetDate.getTime()).to.equal(date.getTime());
    });

    it('treats an empty object replacing a Date as a change', () => {
        const entity = new RallyEntity({ TargetDate: new Date(0) });

        entity.TargetDate = {};

        expect(entity.getChanges()).to.have.keys('TargetDate');
    });

    it('returns an entity set on a field from toJSON as the same instance', () => {
        const user = new RallyEntity({ ObjectID: 9, _ref: '/user/9' });
        const entity = new RallyEntity({});

        entity.setCustomField('c_Reviewer', user);

        expect(entity.toJSON().c_Reviewer).to.equal(user);
    });

    it('treats a Date replacing an empty object as a change', () => {
        const entity = new RallyEntity({ TargetDate: {} });

        entity.TargetDate = new Date(0);

        expect(entity.getChanges()).to.have.keys('TargetDate');
    });

    it('treats a valid Date replacing an invalid one as a change', () => {
        const entity = new RallyEntity({ TargetDate: new Date('invalid') });

        entity.TargetDate = new Date('2026-03-15T00:00:00.000Z');

        expect(entity.getChanges()).to.have.keys('TargetDate');
    });

    it('copies dates, so changing one in place is seen as a change', () => {
        const date = new Date('2026-03-15T10:30:00.000Z');
        const entity = new RallyEntity({ TargetDate: date });

        date.setUTCFullYear(2030);
        expect(entity.TargetDate.getUTCFullYear()).to.equal(2026);

        entity.TargetDate.setUTCFullYear(2031);
        expect(entity.getChanges()).to.have.keys('TargetDate');
    });

    it('detects a changed date and ignores an equal one', () => {
        const entity = new RallyEntity({ TargetDate: new Date('2026-03-15T00:00:00.000Z') });

        entity.TargetDate = new Date('2026-03-15T00:00:00.000Z');
        expect(entity.getChanges()).to.deep.equal({});

        entity.TargetDate = new Date('2026-04-01T00:00:00.000Z');
        expect(entity.getChanges()).to.have.keys('TargetDate');
    });

    it('treats two invalid dates as unchanged', () => {
        const entity = new RallyEntity({ TargetDate: new Date('invalid') });

        entity.TargetDate = new Date('also invalid');

        expect(entity.getChanges()).to.deep.equal({});
    });

    it('treats a Date replacing a string as a change', () => {
        const entity = new RallyEntity({ TargetDate: '2026-03-15T00:00:00.000Z' });

        entity.TargetDate = new Date('2026-03-15T00:00:00.000Z');

        const changes = entity.getChanges();
        expect(changes).to.have.keys('TargetDate');
        expect(changes.TargetDate).to.be.instanceOf(Date);
        expect(changes.TargetDate.toISOString()).to.equal('2026-03-15T00:00:00.000Z');
    });
});

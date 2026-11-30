/**
 * @jest-environment node
 *
 * Leaving the open project (fix round 1 of P11-jatko-1, review C-01 / A-02): the running AI requests are stopped only
 * once the switch is certain, and the rows of the stop reach the file only when the author saved or had nothing
 * unsaved.
 */
const { LEFT, leftBy, writeAfterStop, changedFrom } = require('../../src/services/project/leaveProject');

describe('leftBy: the save question as the way the project was left', () => {
  test('a project without unsaved changes is not asked and is left clean', () => {
    expect(leftBy(false)).toBe('clean');
    expect(leftBy(false, 'cancel')).toBe('clean');
  });

  test('Tallenna leaves it saved only when the save went through; Peruuta and a cancelled name dialog stay', () => {
    expect(leftBy(true, 'save', true)).toBe('save');
    expect(leftBy(true, 'save', false)).toBeNull();
    expect(leftBy(true, 'cancel')).toBeNull();
    expect(leftBy(true, undefined)).toBeNull();
  });

  test('Älä tallenna leaves it discarded', () => {
    expect(leftBy(true, 'discard')).toBe('discard');
    expect(Object.values(LEFT).sort()).toEqual(['clean', 'discard', 'save']);
  });
});

describe('writeAfterStop: the file gets what came after the answer only when the author saved or had nothing unsaved', () => {
  const file = '/kirjat/A.faust';

  test('saved or clean, with a file and something new: written again', () => {
    expect(writeAfterStop({ left: 'save', changed: true, filePath: file })).toBe(true);
    expect(writeAfterStop({ left: 'clean', changed: true, filePath: file })).toBe(true);
  });

  test('never after Älä tallenna, never without a file, never when nothing came', () => {
    expect(writeAfterStop({ left: 'discard', changed: true, filePath: file })).toBe(false);
    expect(writeAfterStop({ left: 'clean', changed: true, filePath: null })).toBe(false);
    expect(writeAfterStop({ left: 'save', changed: true, filePath: '' })).toBe(false);
    expect(writeAfterStop({ left: 'save', changed: false, filePath: file })).toBe(false);
    expect(writeAfterStop({ left: null, changed: true, filePath: file })).toBe(false);
    expect(writeAfterStop()).toBe(false);
  });
});

describe('changedFrom: the project of the render after the rows came', () => {
  test('waits until the value is another one', async () => {
    const before = { aiLog: [] };
    const after = { aiLog: [{ id: 'r1' }] };
    let value = before;
    let slept = 0;
    const sleep = async () => { slept += 1; if (slept === 3) value = after; };
    await expect(changedFrom(() => value, before, { sleep })).resolves.toBe(after);
    expect(slept).toBe(3);
  });

  test('gives up after waitMs with what there is; a value already new needs no wait; a throwing read is the old one', async () => {
    const before = {};
    let slept = 0;
    const sleep = async () => { slept += 1; };
    await expect(changedFrom(() => before, before, { waitMs: 100, stepMs: 20, sleep })).resolves.toBe(before);
    expect(slept).toBe(5);
    const fresh = {};
    slept = 0;
    await expect(changedFrom(() => fresh, before, { sleep })).resolves.toBe(fresh);
    expect(slept).toBe(0);
    await expect(changedFrom(() => { throw new Error('x'); }, before, { waitMs: 40, stepMs: 20, sleep })).resolves.toBe(before);
  });
});

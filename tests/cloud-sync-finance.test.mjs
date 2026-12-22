import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';

const source = await readFile(new URL('../cloud-sync.js', import.meta.url), 'utf8');
const hash = async value => [...new Uint8Array(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');

async function setup({ local, remote, baseline, confirmValue = true }) {
  const storage = new Map();
  if (baseline) storage.set(`agenda-sync-module-baseline-v1:user-1:finance`, await hash(baseline));
  const localState = structuredClone(local);
  const remoteWire = structuredClone(remote);
  let remoteVersion = 2, writes = 0;
  const finance = {
    async backupExport() { return structuredClone(localState); },
    async backupRestore(incoming) {
      const ids = new Set(incoming.map(row => row.id));
      localState.splice(0, localState.length, ...incoming, ...localState.filter(row => !ids.has(row.id)));
    }
  };
  const window = {
    AgendaAuth: {
      account: { userId: 'user-1' },
      async api(path, options) {
        if (path.startsWith('/rest/v1/agenda_sync_records?')) return [{ version: remoteVersion, payload: { format: 'agenda-module-v1', sha256: await hash(remoteWire), data: structuredClone(remoteWire) } }];
        if (path === '/rest/v1/rpc/agenda_apply_sync_record' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          if (body.p_expected_version !== remoteVersion) return [{ applied: false, current_version: remoteVersion }];
          remoteWire.splice(0, remoteWire.length, ...body.p_payload.data);
          writes += 1;
          remoteVersion += 1;
          return [{ applied: true, current_version: remoteVersion }];
        }
        throw new Error(`Unexpected API request: ${path}`);
      },
      async workerHead() { return null; },
      async workerFetch() { throw new Error('No blob expected in this test'); }
    },
    AgendaFinance: finance
  };
  const context = {
    window, localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    TextEncoder, URLSearchParams, crypto: webcrypto, Blob, btoa, atob,
    confirm: () => confirmValue, console
  };
  vm.runInNewContext(source, context);
  return { window, localState, remoteWire, storage, get writes() { return writes; } };
}

test('pulls remote finance changes when local matches the last shared baseline', async () => {
  const shared = [{ id: 'debt-1', type: 'debt', name: 'Banco', original: 1000, balance: 1000 }];
  const phone = [...shared, { id: 'pay-1', type: 'debtPayment', debtId: 'debt-1', amount: 200, date: '2026-12-01' }];
  const state = await setup({ local: shared, remote: phone, baseline: shared });
  const result = await state.window.AgendaModulesSync.reconcileFinance();
  assert.equal(result.note, 'Finanzas: cambios remotos aplicados');
  assert.deepEqual(state.localState.map(row => row.id), ['debt-1', 'pay-1']);
  assert.equal(state.writes, 0);
});

test('preserves both copies and does not overwrite the cloud when both changed and merge is declined', async () => {
  const shared = [{ id: 'debt-1', type: 'debt', name: 'Banco', balance: 1000 }];
  const local = [...shared, { id: 'pay-local', type: 'debtPayment', debtId: 'debt-1', amount: 50, date: '2026-12-02' }];
  const remote = [...shared, { id: 'pay-phone', type: 'debtPayment', debtId: 'debt-1', amount: 200, date: '2026-12-01' }];
  const state = await setup({ local, remote, baseline: shared, confirmValue: false });
  const result = await state.window.AgendaModulesSync.reconcileFinance();
  assert.equal(result.note, 'Finanzas: conflicto conservado sin sobrescribir');
  assert.deepEqual(state.localState.map(row => row.id), ['debt-1', 'pay-local']);
  assert.deepEqual(state.remoteWire.map(row => row.id), ['debt-1', 'pay-phone']);
  assert.equal(state.writes, 0);
});

import { applyOperation, requireRule, validateWorkspace } from '../domain/workspace.js';

export function commitWorkspaceCommand(state, command, input, { role, actorId, actorOverride = null, idempotencyKey, expectedRevision, now, uuid, contentOperation, serverOnly = false }) {
  if (command === 'automation.alert.record') requireRule(serverOnly === true, 'FORBIDDEN');
  const key = actorId ? `${actorId}:${idempotencyKey}` : idempotencyKey;
  const fingerprint = JSON.stringify({ command, input, role });
  const previous = Object.hasOwn(state.idempotency, key) && state.idempotency[key];
  if (previous) {
    requireRule(previous.fingerprint === fingerprint, 'IDEMPOTENCY_CONFLICT');
    return state;
  }
  requireRule(idempotencyKey && expectedRevision === state.revision, 'CONFLICT');
  const context = { role, actorId, actorOverride, id: uuid(), now: now(), serverOnly };
  const operation = command.startsWith('content.') || command.startsWith('automation.') ? contentOperation : applyOperation;
  const next = operation(state, command, input, context);
  if (next === state) return state;
  next.revision++;
  next.updatedAt = context.now;
  next.idempotency[key] = { fingerprint, at: context.now };
  return validateWorkspace(next);
}

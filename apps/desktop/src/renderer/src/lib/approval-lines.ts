import type { ApprovalRequest } from '@assistant/protocol';

/** The one sentence read for a request that needs a click. Nothing of the request itself is read. */
export const NEEDS_CLICK = 'This needs your approval in the app.';

/** Read when the second check doubted the request. Its own words are a model's, and are never read. */
export const DOUBTED = 'A second check found this suspicious.';

/** How much of one field is read. The rest is on screen, and the read-out says how much that is. */
export const VALUE_LIMIT = 200;
/** How many fields are read. A read-out that never ends is one nobody hears to its end. */
export const FIELD_LIMIT = 6;

const sentence = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return /[.!?]$/.test(flat) ? flat : `${flat}.`;
};

/**
 * What is read aloud for a request a spoken yes may answer. Every word comes
 * from the request the core made out of the checked input: its title, its
 * fields and the reasons the rules gave. Nothing of the model's is in it.
 *
 * A small change is read as its title (D-109). A request that would need a
 * click, with approve by voice on, is read out in full (D-137), because the
 * yes then stands in for reading the card.
 */
export function approvalLines(request: ApprovalRequest, again: boolean): string[] {
  if (again) return ['Please say yes or no.'];
  if (!request.spokenApproval) return [sentence(request.title), 'Please confirm.'];
  const lines = [sentence(request.title)];
  for (const { label, value } of request.fields.slice(0, FIELD_LIMIT)) {
    const flat = value.replace(/\s+/g, ' ').trim();
    const more = flat.length - VALUE_LIMIT;
    lines.push(sentence(`${label}: ${more > 0 ? flat.slice(0, VALUE_LIMIT) : flat}`));
    if (more > 0) lines.push(`There are ${more} more characters on screen.`);
  }
  const unread = request.fields.length - FIELD_LIMIT;
  if (unread > 0) lines.push(`There ${unread === 1 ? 'is 1 more field' : `are ${unread} more fields`} on screen.`);
  for (const reason of request.reasons) lines.push(sentence(reason));
  if (request.secondOpinion !== null && request.secondOpinion.verdict !== 'ok') lines.push(DOUBTED);
  lines.push('Say yes to approve, or no.');
  return lines;
}

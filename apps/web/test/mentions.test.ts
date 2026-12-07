import { describe, expect, it } from 'vitest';
import type { ActorRef } from '../src/api';
import { toStored, toTyped } from '../src/components/MentionArea';

const actors = new Map<string, ActorRef>([
  { id: 'olivia', name: 'Olivia', kind: 'user' as const },
  { id: 'sam', name: 'Sam Ortiz', kind: 'user' as const },
  { id: 'mine', name: 'Claude', kind: 'agent' as const, ownerId: 'olivia' },
  { id: 'sams', name: 'Claude', kind: 'agent' as const, ownerId: 'sam' },
].map((a) => [a.id, a]));

describe('mentions as they are typed', () => {
  it('names a teammate’s agent by its person, so two agents called Claude stay apart', () => {
    const body = 'Compare notes @[actor:mine] and @[actor:sams], then tell @[actor:sam]';
    const { text, mentions } = toTyped(body, actors, 'olivia');
    expect(text).toBe("Compare notes @Claude and @Sam's Claude, then tell @Sam Ortiz");
    expect(toStored(text, mentions)).toBe(body);
  });

  it('keeps your own name when a comment mentions you', () => {
    expect(toTyped('Ask @[actor:olivia]', actors, 'olivia').text).toBe('Ask @Olivia');
  });
});

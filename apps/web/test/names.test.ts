import { describe, expect, it } from 'vitest';
import type { ActorRef } from '../src/api';
import { actorName, assigneeUnits, namesOwner, ownedPrefix, unitLabel } from '../src/lib';

const daniel: ActorRef = { id: 'p-daniel', name: 'Daniel Lee', kind: 'human' };
const sam: ActorRef = { id: 'p-sam', name: 'Sam Ortiz', kind: 'human' };
const agent = (id: string, name: string, ownerId = daniel.id): ActorRef => ({ id, name, kind: 'agent', app: 'claude', ownerId });
const claude = agent('a-claude', 'Claude');
const named = agent('a-named', "Daniel's Claude");
const all = new Map([daniel, sam, claude, named].map((a) => [a.id, a]));

describe('agents named after their person', () => {
  it('knows a name that already says whose it is', () => {
    for (const n of ["Daniel's Claude", 'Daniel’s Claude', 'daniel’s claude', 'Daniel Lee’s helper', 'Daniels Claude', "Daniel' Claude"]) {
      expect(namesOwner(n, 'Daniel Lee'), n).toBe(true);
    }
    for (const n of ['Claude', 'Danielle’s Claude', 'Daniel', "Sam's Claude", 'Daniel Claude']) {
      expect(namesOwner(n, 'Daniel Lee'), n).toBe(false);
    }
    expect(namesOwner('James’ Claude', 'James')).toBe(true);
    expect(namesOwner('A.J.’s bot', 'A.J. Smith')).toBe(true);
  });

  it('names the person once in activity', () => {
    expect(actorName(named, sam.id, all)).toBe("Daniel's Claude");
    expect(actorName(claude, sam.id, all)).toBe("Daniel's Claude");
    expect(actorName(named, daniel.id, all)).toBe("Daniel's Claude");
    expect(actorName(claude, daniel.id, all)).toBe('Claude');
  });

  it('names the person once on the task', () => {
    const [only] = assigneeUnits([named], all);
    expect(unitLabel(only!, sam.id)).toBe("Daniel's Claude");
    expect(ownedPrefix(daniel, only!.agents, sam.id)).toBeNull();
    const [plain] = assigneeUnits([claude], all);
    expect(unitLabel(plain!, sam.id)).toBe('Daniel Lee’s Claude');
    expect(unitLabel(plain!, daniel.id)).toBe('Your Claude');
  });
});

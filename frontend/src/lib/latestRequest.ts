export class LatestRequest {
  private controller: AbortController | null = null;

  begin(): AbortController {
    this.cancel();
    const controller = new AbortController();
    this.controller = controller;
    return controller;
  }

  current(): AbortController | null {
    return this.controller;
  }

  isCurrent(controller: AbortController | null): boolean {
    return controller !== null && this.controller === controller && !controller.signal.aborted;
  }

  cancel(): void {
    this.controller?.abort();
    this.controller = null;
  }
}

type StudentIdentity = {id: string; student_no?: string; username?: string};

export function resolveRoster(text: string, members: StudentIdentity[]) {
  const byNumber = new Map<string, Set<string>>();
  const byUsername = new Map<string, Set<string>>();
  const add = (index: Map<string, Set<string>>, key: string, id: string) => {
    if (!key) return;
    let ids = index.get(key);
    if (!ids) index.set(key, ids = new Set());
    ids.add(id);
  };
  for (const member of members) {
    add(byNumber, (member.student_no ?? '').trim(), member.id);
    add(byUsername, (member.username ?? '').trim().toLowerCase(), member.id);
  }
  const selected = new Set<string>();
  const unknown: string[] = [];
  const ambiguous: string[] = [];
  const keys = new Set(text.split(/[\s,;，；]+/).map(value=>value.trim()).filter(Boolean));
  for (const key of keys) {
    const candidates = new Set([...(byNumber.get(key) ?? []), ...(byUsername.get(key.toLowerCase()) ?? [])]);
    if (candidates.size === 0) unknown.push(key);
    else if (candidates.size !== 1) ambiguous.push(key);
    else selected.add(candidates.values().next().value!);
  }
  return {selected: [...selected], unknown, ambiguous};
}

/** Coalesce concurrent flushes and drain pending changes with one writer. */
export class SerialFlush {
  private pending: Promise<void> | null = null;

  get active(): boolean {
    return this.pending !== null;
  }

  flush(writeNext: () => Promise<boolean>): Promise<void> {
    if (this.pending) return this.pending;
    const work = Promise.resolve().then(async () => {
      while (await writeNext()) { /* Continue until all changes are saved. */ }
    });
    const pending = work.finally(() => {
      if (this.pending === pending) this.pending = null;
    });
    this.pending = pending;
    return pending;
  }
}

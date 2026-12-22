// Each editor decides which fields to copy. Immutable recordings and songs
// can be shared, while the editor that mutates notes snapshots its own score.
export class EditHistory {
  #undo = [];
  #redo = [];
  #limit;

  constructor(limit) {
    if (!Number.isInteger(limit) || limit < 1)
      throw RangeError("history limit");
    this.#limit = limit;
  }

  get canUndo() {
    return this.#undo.length > 0;
  }
  get canRedo() {
    return this.#redo.length > 0;
  }

  clear() {
    this.#undo.length = this.#redo.length = 0;
  }

  remember(previous) {
    this.#undo.push(previous);
    if (this.#undo.length > this.#limit) this.#undo.shift();
    this.#redo.length = 0;
  }

  // The studio has to validate a song before moving an entry between stacks.
  peek(back) {
    return (back ? this.#undo : this.#redo).at(-1);
  }

  move(back, current, expected = this.peek(back)) {
    const from = back ? this.#undo : this.#redo;
    if (!from.length || from.at(-1) !== expected) return;
    (back ? this.#redo : this.#undo).push(current);
    return from.pop();
  }
}

export class EditQueue {
  #tail = Promise.resolve();

  run(task) {
    const result = this.#tail.then(task);
    // The caller displays its own error. A failed edit must not block the next.
    this.#tail = result.catch(() => {});
    return result;
  }

  async settle() {
    let last;
    do {
      last = this.#tail;
      await last;
    } while (this.#tail !== last);
  }
}

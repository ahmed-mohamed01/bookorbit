export class XraySlot {
  private held = false;
  private readonly waiting = new Set<() => void>();

  busy(): boolean {
    return this.held;
  }

  async acquire(): Promise<() => void> {
    if (!this.held) {
      this.held = true;
      return this.releaseHandle();
    }
    return new Promise((resolve) => {
      const admit = () => {
        this.waiting.delete(admit);
        resolve(this.releaseHandle());
      };
      this.waiting.add(admit);
    });
  }

  private releaseHandle(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.values().next().value;
      if (next) next();
      else this.held = false;
    };
  }
}

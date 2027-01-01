import type { Tags } from './wire.js';

export interface StartOptions {
  app: string;
  person: string | number;
  collector?: string;
}

export const findings = {
  start(options: StartOptions): void {
    // TODO: does nothing yet. The queue and the sending replace this.
  },

  track(name: string, number?: number, tags?: Tags): void {
    // TODO: does nothing yet. The queue and the sending replace this.
  },
};

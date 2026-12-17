/**
 * Independent expected-state model. It is built only from what the harness's own actors did (and from the
 * simulator oracle), never from the product's state or code. It must not import from the product.
 */
export interface ExpectedMessage {
  text: string;
  from: string;
  audience: 'all' | 'direct' | 'group';
  /** Actor names. Empty for `all`. */
  to: string[];
}

export interface ExpectedAnnotation {
  label: string;
  /** [longitude, latitude] vertices of the current version. */
  coordinates: Array<[number, number]>;
  versions: Array<{ by: string }>;
  retired: boolean;
}

export class ExpectedModel {
  incident: { title: string; location: { latitude: number; longitude: number }; owner: string; status: 'active' | 'ended' } | null = null;
  readonly present = new Set<string>();
  readonly left = new Set<string>();
  readonly messages: ExpectedMessage[] = [];
  readonly annotations = new Map<string, ExpectedAnnotation>();
  readonly observations: Array<{ text: string; by: string; at: { latitude: number; longitude: number } | null }> = [];

  join(name: string): void {
    this.present.add(name);
  }

  leave(name: string): void {
    this.present.delete(name);
    this.left.add(name);
  }

  /** Who may see a message: everyone for broadcasts; otherwise the sender and named recipients. */
  canSee(m: ExpectedMessage, viewer: string): boolean {
    return m.audience === 'all' || m.from === viewer || m.to.includes(viewer);
  }

  messagesVisibleTo(viewer: string): ExpectedMessage[] {
    return this.messages.filter((m) => this.canSee(m, viewer));
  }

  messagesHiddenFrom(viewer: string): ExpectedMessage[] {
    return this.messages.filter((m) => !this.canSee(m, viewer));
  }
}

// The Practice mixer drawer: closed by default on phones, open on wider layouts. The width default
// applies until the user toggles the drawer; the choice then stays for the session (in memory:
// the shell has no preference slot for layout state).

export const PHONE_QUERY = "(max-width: 540px)";

export class MixerDrawer {
  private choice: boolean | undefined;
  private applied = true;

  constructor(
    private readonly details: HTMLDetailsElement,
    private readonly phone: MediaQueryList,
  ) {
    this.apply();
    details.addEventListener("toggle", () => {
      // `toggle` also fires, later, for our own `open` assignment; only a differing state is a choice.
      if (details.open !== this.applied) this.choice = details.open;
    });
    phone.addEventListener("change", () => this.apply());
  }

  private apply(): void {
    this.applied = this.choice ?? !this.phone.matches;
    this.details.open = this.applied;
  }
}

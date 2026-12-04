// tokens.css raises --kannel-target-min to 40px under :root[data-touch="true"], so the host
// device capabilities are mirrored onto data-touch.

export interface DeviceInput {
  deviceCapabilities?: { touch?: boolean };
}

export function applyDeviceCapabilities(
  target: { dataset: Record<string, string | undefined> },
  input: DeviceInput,
): void {
  if (input.deviceCapabilities?.touch === true) {
    target.dataset.touch = "true";
  } else {
    delete target.dataset.touch;
  }
}

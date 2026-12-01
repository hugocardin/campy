/**
 * D5 Phase F Stripe stub gate.
 * Server actions must refuse simulate_booking_payment unless this is on.
 * Never enable in real production pay environments.
 */
export const CAMPY_SIMULATED_PAYMENTS_ENV = "CAMPY_SIMULATED_PAYMENTS";

export function isSimulatedPaymentsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[CAMPY_SIMULATED_PAYMENTS_ENV] === "1";
}

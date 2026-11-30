// Probes arrive every few seconds: they are neither traced nor access-logged.
export function isHealthPath(url: string | undefined): boolean {
  return /^\/(healthz|readyz)\/?(\?|$)/i.test(url ?? '');
}

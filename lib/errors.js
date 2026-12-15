export class PlannerError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details) {
    super(message);
    this.name = 'PlannerError';
    this.code = code;
    if (details) this.details = details;
  }
}

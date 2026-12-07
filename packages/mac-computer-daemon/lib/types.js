/**
 * Shared types, structured error codes, and wire contracts for
 * @dsh-mobile/mac-computer-daemon (M1).
 */
export class ComputerError extends Error {
    code;
    details;
    constructor(code, message, details) {
        super(message);
        this.name = "ComputerError";
        this.code = code;
        this.details = details;
    }
    toWire() {
        return this.details
            ? { code: this.code, message: this.message, details: this.details }
            : { code: this.code, message: this.message };
    }
}

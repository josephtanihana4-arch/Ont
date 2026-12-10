declare module 'iso_8583' {
  export default class Iso8583 {
    constructor(data?: Record<number | string, string | number>);
    getBufferMessage(): Buffer;
    getIsoJSON(buffer?: Buffer): Record<string, string>;
  }
}

declare module 'sepa' {
  export function validateIBAN(iban: string): boolean;
  export function checksumIBAN(iban: string): number;
  export class Document {
    constructor(type?: string);
    grpHdr: Record<string, unknown>;
    addPaymentInfo(pi: Record<string, unknown>): void;
    createPaymentInfo(): Record<string, unknown>;
    toString(): string;
  }
}

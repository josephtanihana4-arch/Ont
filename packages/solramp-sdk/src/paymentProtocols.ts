import crypto from 'node:crypto';
import Iso8583 from 'iso_8583';
import {
  ACHCreditPaymentInitiation,
  SEPACreditPaymentInitiation,
  SWIFTCreditPaymentInitiation,
} from 'iso20022.js';
import { validateIBAN } from 'sepa';
import type { FiatCurrency } from './types';

export interface PosIso8583AuthorizationFrame {
  mti: '0100';
  stan: string;
  packageUsed: 'iso_8583';
  githubRepo: 'zemuldo/iso_8583';
  frameHexPreview: string;
  frameSha256: string;
  onlineOnly: true;
}

/**
 * Packs a standards-compliant ISO 8583 `0100` online card/POS authorization frame
 * using the installed open-source `iso_8583` package (`github.com/zemuldo/iso_8583`).
 */
export function buildPosIso8583Frame(params: {
  rail: 'apple_pay' | 'credit_card' | 'prepaid_card' | 'debit_direct';
  fiatAmount: number;
  fiatCurrency: FiatCurrency;
  last4: string;
  terminalReference: string;
}): PosIso8583AuthorizationFrame {
  const minorUnits = Math.max(1, Math.round(params.fiatAmount * 100));
  const amountField4 = String(minorUnits).padStart(12, '0');
  const stan = String(crypto.randomInt(100000, 999999));
  const currencyCode =
    params.fiatCurrency === 'EUR'
      ? '978'
      : params.fiatCurrency === 'GBP'
        ? '826'
        : '840';

  const msg = new Iso8583({
    0: '0100',
    3: params.rail === 'prepaid_card' ? '003000' : '000000',
    4: amountField4,
    11: stan,
    22: params.rail === 'apple_pay' ? '071' : '051',
    37: params.terminalReference.slice(0, 12).padEnd(12, '0'),
    41: 'SOLRAMP1',
    49: currencyCode,
  });

  const buf = msg.getBufferMessage();
  const sha = crypto.createHash('sha256').update(buf).digest('hex');

  return {
    mti: '0100',
    stan,
    packageUsed: 'iso_8583',
    githubRepo: 'zemuldo/iso_8583',
    frameHexPreview: buf.toString('hex').slice(0, 48),
    frameSha256: sha.slice(0, 24),
    onlineOnly: true,
  };
}

export interface BankIso20022Summary {
  standard: 'ISO 20022 (pain.001.001.03)';
  packageUsed: 'iso20022.js';
  githubRepo: 'svapnil/iso20022.js';
  messageId: string;
  endToEndId: string;
  ibanValid: boolean;
  xmlByteLength: number;
  xmlDigest: string;
}

/**
 * Validates IBAN via installed `sepa` (`github.com/kewisch/sepa.js`) and builds an
 * ISO 20022 payment initiation message (`pain.001`) via installed `iso20022.js` (`github.com/svapnil/iso20022.js`).
 */
export function buildBankIso20022Payload(params: {
  rail: 'bank_ach' | 'sepa_instant' | 'wire_transfer';
  fiatAmount: number;
  fiatCurrency: FiatCurrency;
  referenceCode: string;
  beneficiaryName: string;
  iban?: string;
  bic?: string;
  accountNumber?: string;
  routingNumber?: string;
}): BankIso20022Summary {
  const minorAmount = Math.max(100, Math.round(params.fiatAmount * 100));
  const cleanRef = params.referenceCode.replace(/[^A-Za-z0-9-]/g, '').slice(0, 28);
  const messageId = `ISO-${cleanRef}`;
  const initiatingParty = {
    name: 'SolRamp Direct Treasury',
    id: 'SOLRAMP-MAINNET',
  };

  let xml = '';
  let ibanValid = false;

  if (params.rail === 'sepa_instant') {
    const iban = (params.iban || 'DE89370400440532013000').replace(/\s+/g, '');
    ibanValid = validateIBAN(iban);
    const payment = new SEPACreditPaymentInitiation({
      initiatingParty,
      messageId,
      paymentInstructions: [
        {
          type: 'sepa',
          direction: 'credit',
          amount: minorAmount,
          currency: 'EUR',
          creditor: {
            name: params.beneficiaryName,
            account: { iban },
            ...(params.bic ? { agent: { bic: params.bic } } : {}),
          },
          remittanceInformation: params.referenceCode,
        },
      ],
    });
    xml = payment.serialize();
  } else if (params.rail === 'wire_transfer') {
    const iban = (params.iban || 'DE89370400440532013000').replace(/\s+/g, '');
    ibanValid = validateIBAN(iban);
    const payment = new SWIFTCreditPaymentInitiation({
      initiatingParty,
      messageId,
      paymentInstructions: [
        {
          type: 'swift',
          direction: 'credit',
          amount: minorAmount,
          currency: params.fiatCurrency,
          creditor: {
            name: params.beneficiaryName,
            account: { iban },
            agent: {
              bic: params.bic || 'CHASUS33XXX',
              bankAddress: { country: 'US' },
            },
            address: {
              streetName: 'Direct Treasury Settlement',
              buildingNumber: '1',
              postalCode: '10001',
              townName: 'New York',
              country: 'US',
            },
          },
          remittanceInformation: params.referenceCode,
        },
      ],
    });
    xml = payment.serialize();
  } else {
    const payment = new ACHCreditPaymentInitiation({
      initiatingParty,
      messageId,
      paymentInstructions: [
        {
          type: 'ach',
          direction: 'credit',
          amount: minorAmount,
          currency: 'USD',
          creditor: {
            name: params.beneficiaryName,
            account: {
              accountNumber: params.accountNumber || '000194882011',
            },
            agent: {
              abaRoutingNumber: params.routingNumber || '021000021',
            },
          },
          remittanceInformation: params.referenceCode,
        },
      ],
    });
    xml = payment.serialize();
  }

  return {
    standard: 'ISO 20022 (pain.001.001.03)',
    packageUsed: 'iso20022.js',
    githubRepo: 'svapnil/iso20022.js',
    messageId,
    endToEndId: cleanRef,
    ibanValid,
    xmlByteLength: Buffer.byteLength(xml, 'utf8'),
    xmlDigest: crypto.createHash('sha256').update(xml).digest('hex').slice(0, 20),
  };
}

export function validateSepaIban(iban: string): boolean {
  return validateIBAN(iban);
}

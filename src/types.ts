export interface Env {
  BOARD_ROOM: DurableObjectNamespace;
  ENVIRONMENT?: string;
  WALLET_MNEMONIC: string;
  X402_PAY_TO: string;
}

export interface BoardConfig {
  id: string;
  createdAt: number;
  pairingCode: string;
  minPaymentAmount: string;
  maxMessageLength: number;
}

export interface Message {
  id: string;
  text: string;
  paidAmount: string;
  txRef: string;
  timestamp: number;
}

export type WsServerMessage =
  | { type: 'init'; pairingCode: string; messages: Message[] }
  | { type: 'message'; message: Message };

export const MAX_MESSAGES = 50;
export const DEFAULT_MAX_MESSAGE_LENGTH = 120;
export const DEFAULT_MIN_PAYMENT_AMOUNT = '0.01';

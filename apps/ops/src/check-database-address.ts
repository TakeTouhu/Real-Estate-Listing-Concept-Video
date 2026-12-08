import { databaseTlsProblems } from "@app/shared";

/**
 * The offline form check of a production database address (C-10, S7): the rule a production start applies, given
 * one line on standard input, answered `ok` or `refused` alone. It opens no connection and never repeats the
 * address. Input of more than one line is refused, as the URL parser would drop a line break inside it.
 */
export function checkDatabaseAddress(input: string): "ok" | "refused" {
  const address = input.replace(/\r?\n$/, "");
  if (address === "" || /[\r\n]/.test(address)) return "refused";
  return databaseTlsProblems(address).length === 0 ? "ok" : "refused";
}

export const ARGUMENT_REFUSAL = "Give the address on standard input, never as an argument; nothing was checked.";

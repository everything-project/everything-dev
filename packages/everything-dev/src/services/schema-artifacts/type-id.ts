import { Option } from "effect";
import { ACCOUNT_ID } from "../registry/keys";

const SEGMENT = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const DOMAIN = `${SEGMENT}(?:\\.${SEGMENT})+`;
const TYPE_ID = new RegExp(`^(?:(${ACCOUNT_ID})/)?(${DOMAIN})/(${SEGMENT})@(0|[1-9][0-9]*)$`);

export interface TypeId {
  readonly account?: string;
  readonly gateway: string;
  readonly name: string;
  readonly major: number;
}

export function parseTypeId(input: string): Option.Option<TypeId> {
  const match = TYPE_ID.exec(input);
  if (!match) return Option.none();
  const [, account, gateway, name, major] = match;
  return Option.some({
    ...(account === undefined ? {} : { account }),
    gateway: gateway as string,
    name: name as string,
    major: Number(major),
  });
}

export function formatTypeId(id: TypeId): string {
  const short = `${id.gateway}/${id.name}@${id.major}`;
  return id.account === undefined ? short : `${id.account}/${short}`;
}

export function isShortTypeId(id: string): boolean {
  return Option.match(parseTypeId(id), {
    onNone: () => false,
    onSome: (parsed) => parsed.account === undefined,
  });
}

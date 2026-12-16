import { Option, SchemaRepresentation } from "effect";
import { stableStringify } from "every-plugin/version-manifest";
import { documentOf, type TypeRecord } from "./record";
import { parseTypeId } from "./type-id";

type Node = SchemaRepresentation.Representation;

export interface Violation {
  readonly path: string;
  readonly reason: string;
}

const ROOT = "(root)";

function child(path: string, segment: string): string {
  return path === ROOT ? segment : `${path}${segment.startsWith("[") ? "" : "."}${segment}`;
}

function propertyName(name: PropertyKey): string {
  return typeof name === "symbol" ? name.toString() : String(name);
}

export function closedSubsetViolations(
  document: SchemaRepresentation.Document,
): ReadonlyArray<Violation> {
  const violations: Array<Violation> = [];
  const visit = (node: Node, path: string): void => {
    if (node._tag !== "Reference" && node.checks.length > 0) {
      violations.push({ path, reason: "carries a check, which a record cannot revive" });
    }
    switch (node._tag) {
      case "Unknown":
      case "Any":
        violations.push({ path, reason: `is ${node._tag}, which leaves the type open` });
        return;
      case "Declaration":
        violations.push({ path, reason: "is a Declaration, which needs code to revive" });
        return;
      case "Reference":
        if (Option.isNone(parseTypeId(node.$ref))) {
          violations.push({ path, reason: `references "${node.$ref}", which is not a type ID` });
        }
        return;
      case "Suspend":
        visit(node.thunk, path);
        return;
      case "Objects":
        if (node.indexSignatures.length > 0) {
          violations.push({ path, reason: "has an index signature, which leaves the type open" });
        }
        for (const property of node.propertySignatures) {
          visit(property.type, child(path, propertyName(property.name)));
        }
        return;
      case "Arrays":
        node.elements.forEach((element, index) => {
          visit(element.type, child(path, `[${index}]`));
        });
        for (const rest of node.rest) visit(rest, child(path, "[]"));
        return;
      case "Union":
        for (const member of node.types) visit(member, path);
        return;
      default:
        return;
    }
  };
  visit(document.representation, ROOT);
  return violations;
}

function literalOf(node: Node): string | undefined {
  if (node._tag !== "Literal") return undefined;
  return typeof node.literal === "bigint" ? `${node.literal}n` : JSON.stringify(node.literal);
}

function encoded(node: Node): string {
  return stableStringify(SchemaRepresentation.toJson({ representation: node, references: {} }));
}

export function additiveViolations(
  previous: TypeRecord,
  next: TypeRecord,
): ReadonlyArray<Violation> {
  if (previous.id !== next.id) {
    return [
      { path: ROOT, reason: `compares ${previous.id} with ${next.id}, not two minors of one type` },
    ];
  }
  if (next.minor <= previous.minor) {
    return [{ path: ROOT, reason: `minor ${next.minor} does not follow minor ${previous.minor}` }];
  }
  const violations: Array<Violation> = [];
  const retyped = (path: string, from: Node, to: Node): void => {
    violations.push({ path, reason: `changed from ${from._tag} to ${to._tag}` });
  };
  const compare = (from: Node, to: Node, path: string): void => {
    if (from._tag !== to._tag) {
      retyped(path, from, to);
      return;
    }
    switch (from._tag) {
      case "Reference":
        if (to._tag === "Reference" && from.$ref !== to.$ref) {
          violations.push({ path, reason: `changed from ${from.$ref} to ${to.$ref}` });
        }
        return;
      case "Literal":
        if (literalOf(from) !== literalOf(to)) {
          violations.push({ path, reason: `changed from ${literalOf(from)} to ${literalOf(to)}` });
        }
        return;
      case "Suspend":
        if (to._tag === "Suspend") compare(from.thunk, to.thunk, path);
        return;
      case "Enum":
      case "TemplateLiteral":
        if (encoded(from) !== encoded(to)) {
          violations.push({ path, reason: `changed its ${from._tag} members` });
        }
        return;
      case "Objects": {
        if (to._tag !== "Objects") return;
        const after = new Map(to.propertySignatures.map((p) => [propertyName(p.name), p]));
        for (const before of from.propertySignatures) {
          const name = propertyName(before.name);
          const at = child(path, name);
          const now = after.get(name);
          if (now === undefined) {
            violations.push({ path: at, reason: "was removed" });
            continue;
          }
          after.delete(name);
          if (now.isOptional !== before.isOptional) {
            violations.push({
              path: at,
              reason: before.isOptional ? "became required" : "became optional",
            });
          }
          compare(before.type, now.type, at);
        }
        for (const [name, added] of after) {
          if (!added.isOptional) {
            violations.push({ path: child(path, name), reason: "was added as required" });
          }
        }
        return;
      }
      case "Arrays": {
        if (to._tag !== "Arrays") return;
        if (from.elements.length !== to.elements.length || from.rest.length !== to.rest.length) {
          violations.push({ path, reason: "changed its tuple shape" });
          return;
        }
        from.elements.forEach((element, index) => {
          const now = to.elements[index];
          if (now !== undefined) compare(element.type, now.type, child(path, `[${index}]`));
        });
        from.rest.forEach((rest, index) => {
          const now = to.rest[index];
          if (now !== undefined) compare(rest, now, child(path, "[]"));
        });
        return;
      }
      case "Union": {
        if (to._tag !== "Union") return;
        const literals = (node: SchemaRepresentation.Union) => node.types.map(literalOf);
        const fromLiterals = literals(from);
        const toLiterals = literals(to);
        if (!fromLiterals.includes(undefined) && !toLiterals.includes(undefined)) {
          const gained = toLiterals.filter((value) => !fromLiterals.includes(value));
          const lost = fromLiterals.filter((value) => !toLiterals.includes(value));
          if (gained.length > 0) violations.push({ path, reason: `gained ${gained.join(", ")}` });
          if (lost.length > 0) violations.push({ path, reason: `lost ${lost.join(", ")}` });
          return;
        }
        if (from.types.length !== to.types.length) {
          violations.push({
            path,
            reason: `changed from ${from.types.length} to ${to.types.length} members`,
          });
          return;
        }
        from.types.forEach((member, index) => {
          const now = to.types[index];
          if (now !== undefined) compare(member, now, path);
        });
        return;
      }
      default:
        return;
    }
  };
  compare(documentOf(previous).representation, documentOf(next).representation, ROOT);
  return violations;
}

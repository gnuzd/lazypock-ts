/** The right-hand side of a comparison. Strings are quoted; nothing else is. */
export type FilterValue = string | number | boolean | null

/** One compiled filter expression. */
export class Filter {
  constructor(readonly expression: string) {}

  and(...others: Filter[]): Filter {
    return new Filter([this, ...others].map(wrap).join(' && '))
  }

  or(...others: Filter[]): Filter {
    return new Filter([this, ...others].map(wrap).join(' || '))
  }

  toString(): string {
    return this.expression
  }
}

/** Wrapped so `a.and(b).or(c)` reads in the order it was written. */
const wrap = (filter: Filter): string => `(${filter.expression})`

const quote = (value: FilterValue): string =>
  typeof value === 'string'
    ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
    : value === null
      ? 'null'
      : String(value)

const compare = (field: string, operator: string, value: FilterValue): Filter =>
  new Filter(`${field} ${operator} ${quote(value)}`)

/** One field plus the comparisons the server's grammar accepts on it. */
export type FieldFilter = {
  eq(value: FilterValue): Filter
  ne(value: FilterValue): Filter
  gt(value: FilterValue): Filter
  ge(value: FilterValue): Filter
  lt(value: FilterValue): Filter
  le(value: FilterValue): Filter
  contains(value: string): Filter
  notContains(value: string): Filter
}

/**
 * The `w` handed to `filter`; `Q` narrows the field names to one collection's columns:
 *
 *   filter: (w) => w('title').contains('x').and(w('published').eq(true))
 */
export type FilterBuilder<Q extends string = string> = <F extends Q>(field: F) => FieldFilter

const comparisons = {
  eq: '=',
  ne: '!=',
  gt: '>',
  ge: '>=',
  lt: '<',
  le: '<=',
  contains: '~',
  notContains: '!~',
} as const

/** Field-first builder, also handed to `filter`: `field('views').gt(10)`. */
export const field: FilterBuilder = (<F extends string>(field: F) =>
  Object.fromEntries(
    Object.entries(comparisons).map(([name, operator]) => [
      name,
      (value: FilterValue) => compare(field, operator, value),
    ]),
  )) as FilterBuilder

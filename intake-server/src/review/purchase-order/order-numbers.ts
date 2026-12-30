import {
  isDraftReference,
  partNumber,
  partSpecSupplierDraftId,
  type BoughtAsBasisDto,
  type CompanyPartChoiceDto,
  type MatchKeyDto,
} from '@invimport/contracts'
import { companiesAgree } from '#/processing/match/keys.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import type { CompanyChoice } from '#/review/existing-part-choices.ts'
import type { LotNumbers, OrderAsk, RequestedLot } from './order-facts.ts'
import { ownNumbers } from './supplier-part-choice.ts'

/** A supplier part number Records has for the lot's Part, and whose it is. */
interface GivenNumber {
  company: CompanyChoice['company']
  sku: string
}

/** What Records gives the lot's Part: the one its new Part names, and those added to an existing one. */
export function givenNumbers(
  part: Pick<PartBinding, 'spec'> | undefined,
  companies: readonly CompanyChoice[],
): GivenNumber[] {
  const { supplier } = part?.spec ?? {}
  const draftId = part && partSpecSupplierDraftId(part.spec)
  const own = supplier && {
    company: draftId ? { draft_id: draftId } : { pk: (supplier.company as { pk: string }).pk },
    sku: supplier.sku,
  }
  const added = companies
    .filter(({ role }) => role === 'supplier')
    .map(({ company, number }) => ({ company, sku: number }))
  return [...(own ? [own] : []), ...added]
}

export interface NumberSources {
  given: readonly GivenNumber[]
  /** Several lots share the new Part, so its number says nothing of which one is this lot's. */
  shared: boolean
  /** What was read from the lot, as Match searches with it. */
  read: readonly MatchKeyDto[]
}

type Supplier = Pick<OrderAsk, 'spec' | 'supplierPk' | 'supplierLabel'>

function sameSupplier({ spec, supplierPk }: Supplier, company: GivenNumber['company']) {
  return 'pk' in company
    ? company.pk === supplierPk
    : 'draftId' in spec.supplier && company.draft_id === spec.supplier.draftId
}

/** Whether a number could be the order's supplier's: nothing says that it is another's. */
function couldBeSuppliers(
  key: Extract<MatchKeyDto, { kind: 'sku' }>,
  { supplierPk, supplierLabel }: Supplier,
) {
  if (key.supplier_pk !== undefined) {
    return key.supplier_pk === supplierPk
  }
  return key.supplier === undefined || companiesAgree(key.supplier, supplierLabel)
}

const distinct = (numbers: readonly string[]) => [
  ...new Map(numbers.map((number) => [partNumber(number), number])).values(),
]

/**
 * The numbers a lot has for the order's supplier. One read with no supplier's name counts, since
 * the lot is on that order, unless Records says it is another supplier's.
 */
export function lotNumbers({ given, shared, read }: NumberSources, supplier: Supplier): LotNumbers {
  const own = given.filter(({ company }) => sameSupplier(supplier, company))
  const others = new Set(
    given.filter((item) => !own.includes(item)).map(({ sku }) => partNumber(sku)),
  )

  return {
    confirmed: shared ? [] : distinct(own.map(({ sku }) => sku)),
    read: distinct(
      read.flatMap((key) =>
        key.kind === 'sku' && couldBeSuppliers(key, supplier) && !others.has(partNumber(key.sku))
          ? [key.sku]
          : [],
      ),
    ),
  }
}

/** The numbers other lots of a Part InvenTree has confirmed for it, from the order's supplier. */
export const othersNumbers = (choices: readonly CompanyPartChoiceDto[], supplier: Supplier) =>
  distinct(
    choices
      .filter(({ company }) =>
        sameSupplier(supplier, isDraftReference(company) ? company : { pk: company.pk }),
      )
      .map(({ number }) => number),
  )

/** What a choice for the lot is made for now. What the batch adds stays its own once it is made. */
export function boughtAsBasis(
  { part, partSubjectId }: Pick<RequestedLot, 'part' | 'partSubjectId'>,
  newParts: readonly Pick<PartBinding, 'subjectId'>[],
  numbers: Pick<LotNumbers, 'confirmed' | 'read'>,
  { spec: { supplier } }: Pick<OrderAsk, 'spec'>,
): BoughtAsBasisDto {
  const isNew = newParts.some(({ subjectId }) => subjectId === partSubjectId)
  return {
    // Only a new Part has no PK of its own.
    part: isNew ? { part_subject_id: partSubjectId } : { pk: part! },
    supplier: 'draftId' in supplier ? { draft_id: supplier.draftId } : { pk: supplier.pk },
    numbers: ownNumbers(numbers),
  }
}

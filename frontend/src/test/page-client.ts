import { schemas, validationIssues } from '@invimport/contracts'
import { clientOperation, clientRoutes, type ContractName } from '@invimport/contracts/testing'

/**
 * What a proof page shows, checked as the app checks the server: a page answers through the real
 * client, and hands a component only data its contract takes. A page that drifts from a contract
 * says so in the console, which `proof-pages.test.tsx` reads.
 */

/** Starts every line `pageClient` writes, and every error `pageData` throws. */
export const PAGE_PROBLEM = 'proof_page_contract'

/** A reply's fields, without its literal values: some contract types are wider than the client's. */
type Shape<T> = T extends string
  ? string
  : T extends number | boolean | null | undefined
    ? T
    : { [Key in keyof T]: Shape<T[Key]> }

/** A page's answer to a method, which names every field of the reply. */
type Answer<Method> = Method extends (...args: infer Args) => Promise<infer Reply>
  ? (...args: Args) => Promise<Shape<Reply>>
  : never

type Make<Client> = (baseUrl: string, csrfToken: string, transport: typeof fetch) => Client

function contractProblem(name: ContractName, value: unknown) {
  return validationIssues(name, value)
    .map((issue) => `${issue.path || '/'} (${issue.rule})`)
    .join(', ')
}

/** A value a page hands straight to a component, as the contract types it. */
export function pageData<Name extends ContractName>(
  name: Name,
  value: unknown,
): (typeof schemas)[Name]['static'] {
  const refused = contractProblem(name, value)
  if (refused) {
    throw new Error(`${PAGE_PROBLEM}: ${name} ${refused}`)
  }

  return value as (typeof schemas)[Name]['static']
}

/** The contract the replies of the route behind a path meet. */
function replyContract(method: string, pathname: string): ContractName | undefined {
  const sent = pathname.split('/')
  const route = clientRoutes().find(({ method: known, template }) => {
    const segments = template.split('/')
    return (
      known === method &&
      segments.length === sent.length &&
      segments.every((segment, index) => segment.startsWith('{') || segment === sent[index])
    )
  })

  return route && clientOperation(method, route.template)?.responseSchema
}

/**
 * The real client, answered by a page. Each request is checked before the page's answer runs, and
 * each answer as the server's reply would be. It has only the methods the page answers, and what
 * an answer throws reaches the caller as it is.
 */
export function pageClient<Client extends object, Name extends keyof Client>(
  make: Make<Client>,
  answers: { [Key in Name]: Answer<Client[Key]> },
): Pick<Client, Name> {
  const method = (name: Name) =>
    async function (...args: unknown[]) {
      let answerThrew = false

      const transport: typeof fetch = async (input, init) => {
        let answer: unknown
        try {
          answer = await (answers[name] as (...args: unknown[]) => Promise<unknown>)(...args)
        } catch (error) {
          answerThrew = true
          throw error
        }
        const contract = replyContract(init?.method ?? 'GET', new URL(String(input)).pathname)
        const refused = contract && contractProblem(contract, answer)
        if (refused) {
          throw new Error(`${contract} ${refused}`)
        }
        return Response.json(answer)
      }

      const client = make('http://proof.invalid', 'proof-page', transport)
      try {
        return await (client[name] as (...args: unknown[]) => Promise<unknown>)(...args)
      } catch (error) {
        if (!answerThrew) {
          console.error(`${PAGE_PROBLEM}: ${String(name)}: ${(error as Error).message}`)
        }
        throw error
      }
    }

  return Object.fromEntries(
    (Object.keys(answers) as Name[]).map((name) => [name, method(name)]),
  ) as unknown as Pick<Client, Name>
}

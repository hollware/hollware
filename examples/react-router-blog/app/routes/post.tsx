import { HollwareContent, HollwareOutline, previewHeaders } from '@hollware/react'
import {
  data,
  useLoaderData,
  useLocation,
  type HeadersArgs,
  type LoaderFunctionArgs,
} from 'react-router'
import { hollware } from '../hollware.server.ts'
import { Callout } from '../callout.tsx'

async function read(request: Request, slug: string, section: string | null) {
  const reader = hollware.forRequest(request)
  const outline = await reader.getEntry('blog', 'en', slug, { outline: true })
  const sections = outline?.sections ?? []
  if (section !== null && !sections.some(({ id }) => id === section)) return undefined
  const answer = await reader.getEntry(
    'blog',
    'en',
    slug,
    section === null ? {} : { sections: [section] },
  )
  return answer === undefined ? undefined : { ...answer, sections }
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  const section = new URL(request.url).searchParams.get('section')
  let answer
  try {
    answer = await read(request, params['slug'] ?? '', section)
  } catch (error) {
    const headers = previewHeaders(request, error)
    if (!headers.has('set-cookie')) throw error
    throw data('Not found', { status: 404, headers })
  }
  if (answer === undefined) {
    throw data('Not found', { status: 404, headers: previewHeaders(request) })
  }
  const { entry, sections } = answer
  const { title } = entry.frontmatter
  const headers = answer.preview ? previewHeaders(request) : undefined
  return data(
    { entry, sections, section, title: typeof title === 'string' ? title : entry.slug },
    { headers },
  )
}

export function headers({ loaderHeaders }: HeadersArgs) {
  return loaderHeaders
}

export function meta({ loaderData }: { loaderData?: { title: string } }) {
  return [{ title: loaderData?.title ?? 'Not found' }]
}

export default function Post() {
  const { entry, sections, section, title } = useLoaderData<typeof loader>()
  const { pathname } = useLocation()
  return (
    <article>
      <h1>{title}</h1>
      <HollwareOutline
        sections={sections}
        href={({ anchor }) => `${pathname}#${anchor ?? ''}`}
        {...(section === null ? {} : { current: section })}
      />
      <HollwareContent entry={entry} components={{ Callout }} />
    </article>
  )
}

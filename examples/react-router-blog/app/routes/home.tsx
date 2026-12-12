import { previewHeaders } from '@hollware/react'
import { hollware } from '../hollware.server.ts'
import { data, Link, useLoaderData, type HeadersArgs, type LoaderFunctionArgs } from 'react-router'

export async function loader({ request }: LoaderFunctionArgs) {
  let page
  try {
    page = await hollware.forRequest(request).listEntries('blog', { locale: 'en', limit: 20 })
  } catch (error) {
    const headers = previewHeaders(request, error)
    if (!headers.has('set-cookie')) throw error
    throw data('Preview ended', { status: 410, headers })
  }
  return data(
    { posts: page.entries.map((post) => ({ slug: post.slug, title: titleOf(post) })) },
    { headers: previewHeaders(request) },
  )
}

export function headers({ loaderHeaders }: HeadersArgs) {
  return loaderHeaders
}

function titleOf(post: { slug: string; frontmatter: Record<string, unknown> }): string {
  const { title } = post.frontmatter
  return typeof title === 'string' ? title : post.slug
}

export function meta() {
  return [{ title: 'Blog' }]
}

export default function Home() {
  const { posts } = useLoaderData<typeof loader>()
  return (
    <>
      <h1>Blog</h1>
      <ul>
        {posts.map((post) => (
          <li key={post.slug}>
            <Link to={`/blog/${post.slug}`}>{post.title}</Link>
          </li>
        ))}
      </ul>
    </>
  )
}

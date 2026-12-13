import type { NavigationEntry } from '@hollware/client'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vite-plus/test'

import { HollwareBreadcrumbs, HollwareOutline, HollwareTree } from '../src/index.ts'

function page(
  slug: string,
  path: string | null,
  children: NavigationEntry[] = [],
  parent: string | null = null,
): NavigationEntry {
  return { slug, title: slug, description: null, path, order: null, parent, children }
}

const groups = [
  {
    name: null,
    entries: [
      page('cuenta', '/ayuda/cuenta/'),
      page('facturacion', '/ayuda/facturacion/', [
        page('pagos', '/ayuda/facturacion/pagos/', [], 'facturacion'),
      ]),
    ],
  },
]

describe('<HollwareTree>', () => {
  it('nests the children, opens the branch of the page shown and marks it current', () => {
    const html = renderToString(<HollwareTree groups={groups} current="pagos" />)

    expect(html).toBe(
      '<nav aria-label="Pages"><section><ul>' +
        '<li><a href="/ayuda/cuenta/">cuenta</a></li>' +
        '<li><details open=""><summary><a href="/ayuda/facturacion/">facturacion</a></summary>' +
        '<ul><li><a href="/ayuda/facturacion/pagos/" aria-current="page">pagos</a></li></ul>' +
        '</details></li></ul></section></nav>',
    )
  })

  it('keeps a branch closed when the page is not in it, and renders links with the component given', () => {
    function Link(props: { href: string; children?: React.ReactNode }) {
      return (
        <a data-router="" href={props.href}>
          {props.children}
        </a>
      )
    }
    const html = renderToString(<HollwareTree groups={groups} current="cuenta" link={Link} />)

    expect(html).toContain('<details><summary><a data-router="" href="/ayuda/facturacion/">')
    expect(html).toContain('<a data-router="" href="/ayuda/cuenta/">cuenta</a>')
  })
})

describe('<HollwareBreadcrumbs>', () => {
  it('links the ancestors from the root down, and ends with the title of the page', () => {
    const html = renderToString(
      <HollwareBreadcrumbs
        ancestors={[{ slug: 'facturacion', title: 'Facturación', path: '/ayuda/facturacion/' }]}
        title="Pagos"
      />,
    )

    expect(html).toBe(
      '<nav aria-label="Breadcrumbs"><ol><li><a href="/ayuda/facturacion/">Facturación</a></li>' +
        '<li><span aria-current="page">Pagos</span></li></ol></nav>',
    )
  })
})

describe('<HollwareOutline>', () => {
  const sections = [
    { id: 'sec_0000000000000001', heading: null, level: 0, anchor: null },
    {
      id: 'sec_0000000000000002',
      heading: 'From draft to published',
      level: 1,
      anchor: 'from-draft-to-published',
    },
    { id: 'sec_0000000000000003', heading: 'Why it matters', level: 2, anchor: 'why-it-matters' },
  ]

  it('links each section with a heading to its anchor, and marks the one shown', () => {
    const html = renderToString(
      <HollwareOutline sections={sections} current="sec_0000000000000003" />,
    )

    expect(html).toBe(
      '<nav aria-label="Contents"><ol>' +
        '<li data-level="1"><a href="#from-draft-to-published">From draft to published</a></li>' +
        '<li data-level="2"><a href="#why-it-matters" aria-current="page">Why it matters</a></li>' +
        '</ol></nav>',
    )
  })

  it('renders its links with the component given, its label and class', () => {
    function Link(props: { href: string; children?: React.ReactNode }) {
      return (
        <a data-router="" href={props.href}>
          {props.children}
        </a>
      )
    }
    const html = renderToString(
      <HollwareOutline
        sections={sections.slice(2)}
        href={(section) => `?section=${section.id}`}
        link={Link}
        label="On this page"
        className="toc"
      />,
    )

    expect(html).toBe(
      '<nav aria-label="On this page" class="toc"><ol><li data-level="2"><a data-router="" href="?section=sec_0000000000000003">Why it matters</a></li></ol></nav>',
    )
  })
})

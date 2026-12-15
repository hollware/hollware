<script setup lang="ts">
const route = useRoute()
const { data: page, error } = await useHollwarePage(route.path)
if (error.value !== undefined && error.value !== null) {
  throw createError({ statusCode: 404, statusMessage: 'Not found', fatal: true })
}
if (page.value?.outcome === 'redirect') {
  await navigateTo(page.value.path, { redirectCode: 301 })
}
const { data: navigation } = await useHollwareNavigation('help', { locale: 'es' })
const { data: menu } = await useHollwareMenu('main', { locale: 'es' })
const entry = computed(() => (page.value?.outcome === 'ok' ? page.value.entry : undefined))
const ancestors = computed(() => (page.value?.outcome === 'ok' ? page.value.ancestors : []))
const title = computed(() => String(entry.value?.frontmatter['title'] ?? entry.value?.slug ?? ''))
useHead({ htmlAttrs: { lang: 'es' }, title })
</script>

<template>
  <nav v-if="menu" aria-label="Menú">
    <ul>
      <li v-for="item in menu.items" :key="item.id">
        <a v-if="item.href" :href="item.href">{{ item.label }}</a>
        <span v-else>{{ item.label }}</span>
        <ul v-if="item.children.length > 0">
          <li v-for="child in item.children" :key="child.id">
            <a v-if="child.href" :href="child.href">{{ child.label }}</a>
            <span v-else>{{ child.label }}</span>
          </li>
        </ul>
      </li>
    </ul>
  </nav>
  <div v-if="entry" class="help">
    <nav aria-label="Help">
      <section v-for="group in navigation?.groups ?? []" :key="group.name ?? ''">
        <HelpTree :entries="group.entries" :current="entry.slug" />
      </section>
    </nav>
    <article>
      <nav aria-label="Breadcrumbs">
        <ol>
          <li v-for="ancestor in ancestors" :key="ancestor.slug">
            <NuxtLink :to="ancestor.path ?? ''">{{ ancestor.title }}</NuxtLink>
          </li>
          <li>
            <span aria-current="page">{{ title }}</span>
          </li>
        </ol>
      </nav>
      <h1>{{ title }}</h1>
      <HollwareContent :entry="entry" />
    </article>
  </div>
</template>

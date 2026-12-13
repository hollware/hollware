<script setup lang="ts">
const props = defineProps<{ locale: 'es' | 'en' }>()
const route = useRoute()
const slug = String(route.params['slug'])
const section = typeof route.query['section'] === 'string' ? route.query['section'] : undefined
const [{ data: outline }, { data, error }] = await Promise.all([
  useHollwareEntry('blog', props.locale, slug, { outline: true }),
  useHollwareEntry(
    'blog',
    props.locale,
    slug,
    section === undefined ? {} : { sections: [section] },
  ),
])
if (error.value !== undefined && error.value !== null) {
  throw createError({ statusCode: 404, statusMessage: 'Not found', fatal: true })
}
const contents = computed(() =>
  (outline.value?.sections ?? []).filter((one) => one.heading !== null),
)
useHead({
  htmlAttrs: { lang: props.locale },
  title: () => String(data.value?.entry?.frontmatter['title'] ?? ''),
  meta: [
    {
      name: 'description',
      content: () => String(data.value?.entry?.frontmatter['description'] ?? ''),
    },
  ],
})
</script>

<template>
  <article v-if="data?.entry">
    <h1>{{ data.entry.frontmatter['title'] }}</h1>
    <nav aria-label="Contents">
      <ol>
        <li v-for="one in contents" :key="one.id">
          <a
            :href="`${route.path}#${one.anchor}`"
            :aria-current="one.id === section ? 'page' : undefined"
            >{{ one.heading }}</a
          >
        </li>
      </ol>
    </nav>
    <HollwareContent :entry="data.entry" />
  </article>
</template>

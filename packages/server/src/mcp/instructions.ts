export const INSTRUCTIONS = [
  'Hollware is the CMS of a site, and you write its content in Markdown.',
  'Call describe_site first: it gives the locales, the JSON Schema of the frontmatter of each collection, the components the body may use and the contracts every write is checked against.',
  'Work in a ChangeSet: create_changeset opens one, and nothing in it reaches the site until a person puts it live. Pass its id as changeset to create_draft, update_draft, move_entry and unpublish.',
  'Write a whole Markdown file, its frontmatter between two --- lines and then its body, with create_draft, and change it with update_draft and the version you last read.',
  'A draft is saved even when its contracts report errors: fix what the verdict lists, by its path and line, and write again. An answer of conflict means someone wrote since: read the entry again with get_entry.',
  'get_changeset gives what the ChangeSet changes and the verdict of each entry; preview_changeset gives a link to the whole site as it would be. When it is ready, request_review with changeset hands it to a person, who approves it and puts it live in the admin.',
  'publish puts an entry live at once, past any person: use it only when you are asked to and your grant has content:publish, which an owner gives an agent on purpose. Without it the answer is pending_review. publish needs the version you read; needs_acknowledgement lists warnings: publish again with them in acknowledgeWarnings.',
  'Name what upload_asset gave you as asset:ast_… in the frontmatter, or in Markdown: ![alt](asset:ast_…) for an image, [text](asset:ast_…) for a video or a PDF. search finds published entries; list_entries finds drafts too.',
].join('\n')

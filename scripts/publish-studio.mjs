import { validateLabels, applyLabels } from "../studio-app/server/content-labels.js";
import { validateImages } from "../studio-app/server/images.js";
import { createHash } from "node:crypto";
import {
  readFile,
  writeFile,
  readdir,
  mkdir,
  rename,
  unlink,
} from "node:fs/promises";
import { callGemini } from "./publish-blog.mjs";
const SITE = "https://farhanbalouch.com";
const files = {
  blog: "src/data/blog-posts.json",
  story: "src/data/stories.json",
  project: "src/data/stories.json",
  chapter: "src/data/story-chapters.json",
};
const read = async (p, fallback) => {
  try {
    return JSON.parse(await readFile(p, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT" && fallback !== undefined) return fallback;
    throw err;
  }
};
const save = (p, value) => writeFile(p, JSON.stringify(value, null, 2) + "\n");

export function buildSocialPromo(article, suggested) {
  const clean = (text, length) => typeof text === "string"
    ? Array.from(text.trim().replace(/\s+/gu, " ")).slice(0, length).join("")
    : "";
  const title = clean(article.shortTitle || article.title, 90);
  const excerpt = clean(article.excerpt, 150);
  return {
    headline: clean(suggested?.headline, 90) || title,
    subhead: clean(suggested?.subhead, 150) || excerpt,
    scene: clean(suggested?.scene, 700) || `Compose a photorealistic editorial illustration grounded in “${title}”. Use this article context to choose one meaningful subject: ${excerpt} Frame it in natural light, with a clear focal point and room below for a headline.`,
    caption: clean(suggested?.caption, 400) || `${title}\n\n${excerpt}`,
  };
}

async function removePublishedDraft(request) {
  if (request.draftRevision === null) return;
  const path = `content/studio-drafts/${request.id}.json`;
  try {
    if (request.draftRevision !== undefined) {
      const file = await readFile(path);
      const revision = createHash("sha1").update(`blob ${file.length}\0`).update(file).digest("hex");
      if (revision !== request.draftRevision) return;
    }
    await unlink(path);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}
export function buildItem(
  request,
  translations,
  items,
  now = new Date().toISOString(),
) {
  const existing = request.slug
    ? items.find((p) => p.slug === request.slug)
    : null;
  if (request.slug && !existing)
    throw new Error(
      "The original item no longer exists. Refresh Studio before editing.",
    );
  validateLabels(request);
  translations = applyLabels(translations, request);
  const images = validateImages(request.images);
  const media = images === undefined ? {} : { images };
  if (request.kind === "chapter") {
    if (!existing) throw new Error("Choose an existing biography chapter.");
    return {
      ...existing,
      ...media,
      updatedAt: now,
      translations: Object.fromEntries(
        ["en", "hi", "ur"].map((lang) => [
          lang,
          {
            ...existing.translations[lang],
            title: translations[lang].title,
            excerpt: translations[lang].excerpt,
            paragraphs: translations[lang].body || translations[lang].paragraphs || existing.translations[lang].paragraphs,
            editorial: translations[lang].editorial,
            shortTitle: translations[lang].shortTitle,
            secondaryTitle: translations[lang].secondaryTitle,
            moral: translations[lang].moral || existing.translations[lang].moral,
          },
        ]),
      ),
    };
  }
  const base =
    (translations.en.shortTitle || translations.en.title)
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 60)
      .replace(/-$/, "") || "update";
  let slug = request.urlSlug || existing?.slug || base,
    n = 2;
  const taken = value => items.some(p => p !== existing && (p.slug === value || p.aliases?.includes(value)));
  if (request.urlSlug && taken(slug)) throw new Error('That short link is already used. Choose another one.');
  while (!existing && taken(slug)) slug = `${base}-${n++}`;
  return {
    ...existing,
    ...media,
    slug,
    ...(existing && existing.slug !== slug ? { aliases: [...new Set([...(existing.aliases || []), existing.slug])].filter(alias => alias !== slug) } : {}),
    author: { name: "Farhan Balouch", url: `${SITE}/about` },
    publishedAt: existing?.publishedAt || now,
    updatedAt: now,
    ...(request.kind === "project" ? { category: "project" } : {}),
    translations,
  };
}
async function main() {
  for (const dir of [
    "content/requests",
    "content/processed-requests",
    "content/failed-requests",
    "content/studio-results",
  ])
    await mkdir(dir, { recursive: true });
  const receipts = await read("public/publish-receipts.json", []),
    notifications = [];
  const results = await read("content/studio-results.json", []);
  let failed = false;
  for (const file of (await readdir("content/requests"))
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    let request;
    try {
      request = await read(`content/requests/${file}`);
      if (receipts.includes(request.id)) {
        await rename(
          `content/requests/${file}`,
          `content/processed-requests/${file}`,
        );
        continue;
      }
      if (
        !files[request.kind] ||
        typeof request.raw !== "string" ||
        request.raw.length > 50000
      )
        throw new Error("Invalid publishing request.");
      const items = await read(files[request.kind], []);
      if (request.slug && !items.some((p) => p.slug === request.slug))
        throw new Error("The item being edited no longer exists.");
      const newBlog = request.kind === "blog" && !request.slug;
      const { socialPromo, ...translations } = request.metadataOnly
        ? structuredClone(items.find(p => p.slug === request.slug).translations)
        : await callGemini(request.raw, { socialPromo: newBlog, contentKind: request.kind });
      const item = buildItem(request, translations, items);
      const index = items.findIndex((p) => p.slug === item.slug);
      if (index === -1) items.unshift(item);
      else items[index] = item;
      await save(files[request.kind], items);
      const route =
        request.kind === "blog"
          ? "blog"
          : request.kind === "chapter"
            ? "story"
            : "stories";
      const url = `${SITE}/${route}/${item.slug}`;
      const projectItems = request.kind === 'project' ? await read('src/data/projects.json', []) : [];
      const projectLogo = request.kind === 'project' ? projectItems.find((p) => p.slug === item.slug)?.logo : null;
      const contentImage = projectLogo || item.images?.[0]?.src || null;
      const note = {
        id: request.id,
        title: translations.en.title,
        message: `${request.slug ? "Updated" : "New"} ${request.kind === "project" ? "project update" : request.kind}: ${translations.en.title}`,
        url,
        image: typeof contentImage === 'string' && contentImage.startsWith('/') && !contentImage.startsWith('//') ? contentImage : '/favicon.svg',
      };
      if (request.notify) notifications.push(note);
      receipts.push(request.id);
      const prepared = {
        status: "prepared",
        ...note,
        createdAt: new Date().toISOString(),
        ...(newBlog && { socialPromo: buildSocialPromo(translations.en, socialPromo) }),
      };
      results.unshift(prepared);
      await save(`content/studio-results/${request.id}.json`, prepared);
      await rename(
        `content/requests/${file}`,
        `content/processed-requests/${file}`,
      );
      await removePublishedDraft(request);
      console.log("Prepared:", request.kind, item.slug);
    } catch (err) {
      failed = true;
      results.unshift({
        id: request?.id || file.replace(".json", ""),
        status: "failed",
        title:
          request?.raw?.split("\n")[0]?.slice(0, 100) || "Publishing request",
        error: String(err.message).replace(/key=[^\s&]+/g, "key=[redacted]"),
        createdAt: new Date().toISOString(),
      });
      console.error(
        "Publishing failed for",
        file,
        err.message.replace(/key=[^\s&]+/g, "key=[redacted]"),
      );
      await rename(
        `content/requests/${file}`,
        `content/failed-requests/${file}`,
      );
      await save(`content/studio-results/${file}`, {
        status: "failed",
        error:
          "AI publishing failed. Check the workflow details and reconnect or retry from your original draft.",
      });
    }
  }
  await save("content/studio-results.json", results.slice(0, 50));
  await save("public/publish-receipts.json", receipts.slice(-500));
  await save("content/studio-notifications.json", notifications);
  // Validation failures are visible even when other requests succeed.
  await writeFile("content/studio-failed.txt", failed ? "1" : "0");
}
if (process.argv[1]?.endsWith("publish-studio.mjs"))
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });

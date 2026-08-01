/**
 * Links, anchors and media.
 *
 * Anchor text and image attributes are the part of a page that a crawler reads
 * but a person never sees, so they degrade silently — nobody notices that every
 * link says "read more" until something tries to follow them.
 */

const signals = facts => facts.raw?.signals ?? {};

/** Resources captured during the render, which is the only place byte sizes exist. */
const resourcesOfType = (facts, type) => (facts.resources?.list ?? []).filter(resource => resource.type === type);

export const LINK_MEDIA_CHECKS = [
  {
    code: 'EMPTY_ANCHOR_TEXT',
    detect: facts => {
      const anchors = signals(facts).anchors;
      if (!anchors?.empty) return null;
      return { count: anchors.empty, samples: anchors.emptySamples };
    },
  },
  {
    code: 'GENERIC_ANCHOR_TEXT',
    detect: facts => {
      const anchors = signals(facts).anchors;
      if (!anchors?.generic) return null;
      return { count: anchors.generic, samples: anchors.genericSamples };
    },
  },
  {
    code: 'INTERNAL_NOFOLLOW',
    detect: facts => {
      const count = signals(facts).anchors?.internalNofollow ?? 0;
      return count ? { count } : null;
    },
  },
  {
    code: 'TOO_MANY_OUTLINKS',
    detect: (facts, config) => {
      const total = facts.raw?.links?.total ?? 0;
      return total > config.scoring.maxOutlinks
        ? { total, internal: facts.raw?.links?.sameOriginCount ?? 0,
          external: facts.raw?.links?.externalCount ?? 0, threshold: config.scoring.maxOutlinks }
        : null;
    },
  },
  {
    code: 'NO_EXTERNAL_LINKS',
    detect: facts => {
      const external = facts.raw?.links?.externalCount ?? 0;
      const words = facts.raw?.wordCount ?? facts.rendered?.wordCount ?? 0;
      // Only meaningful on a substantial page — a login screen citing nothing is
      // fine, a 1,500-word article citing nothing reads as unsourced.
      return external === 0 && words > 600 ? { wordCount: words } : null;
    },
  },
  {
    code: 'IMG_NO_DIMENSIONS',
    detect: facts => {
      const images = signals(facts).images;
      if (!images?.missingDimensions) return null;
      return { count: images.missingDimensions, total: images.total };
    },
  },
  {
    code: 'IMG_ALT_TOO_LONG',
    detect: (facts, config) => {
      const images = signals(facts).images;
      if (!images?.altTooLong) return null;
      return { count: images.altTooLong, threshold: config.scoring.maxAltChars };
    },
  },
  {
    code: 'IMG_NO_LAZY_LOADING',
    detect: (facts, config) => {
      const images = signals(facts).images;
      if (!images) return null;
      return images.total > config.scoring.maxImagesWithoutLazy && images.lazy === 0
        ? { total: images.total, lazy: images.lazy }
        : null;
    },
  },
  {
    code: 'IMG_LEGACY_FORMAT',
    detect: facts => {
      const images = signals(facts).images;
      if (!images?.legacyFormat) return null;
      return { count: images.legacyFormat, total: images.total };
    },
  },
  {
    code: 'IMG_NO_SRCSET',
    detect: (facts, config) => {
      const images = signals(facts).images;
      if (!images) return null;
      return images.total > config.scoring.maxImagesWithoutLazy && images.withSrcset === 0
        ? { total: images.total }
        : null;
    },
  },
  {
    code: 'IMG_OVERSIZED',
    detect: (facts, config) => {
      const heavy = resourcesOfType(facts, 'image')
        .filter(resource => (resource.bytes ?? 0) > config.scoring.largeImageBytes)
        .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
      if (!heavy.length) return null;
      return {
        count: heavy.length,
        thresholdBytes: config.scoring.largeImageBytes,
        largest: heavy.slice(0, 5).map(resource => ({ url: resource.url, bytes: resource.bytes })),
      };
    },
  },
  {
    code: 'IMG_BROKEN',
    detect: facts => {
      const broken = resourcesOfType(facts, 'image')
        .filter(resource => resource.status !== null && resource.status !== undefined && resource.status >= 400);
      if (!broken.length) return null;
      return {
        count: broken.length,
        samples: broken.slice(0, 5).map(resource => ({ url: resource.url, status: resource.status })),
      };
    },
  },
  {
    code: 'MANY_REQUESTS',
    detect: (facts, config) => {
      const total = (facts.resources?.list ?? []).length;
      return total > config.scoring.maxResourceCount
        ? { total, threshold: config.scoring.maxResourceCount }
        : null;
    },
  },
  {
    code: 'HEAVY_PAGE_WEIGHT',
    detect: (facts, config) => {
      const resources = facts.resources?.list ?? [];
      if (!resources.length) return null;
      const bytes = resources.reduce((sum, resource) => sum + (resource.bytes ?? 0), 0) + (facts.raw?.htmlBytes ?? 0);
      return bytes > config.scoring.maxTotalPageBytes
        ? { bytes, threshold: config.scoring.maxTotalPageBytes, resources: resources.length }
        : null;
    },
  },
  {
    code: 'NO_PRECONNECT',
    detect: (facts, config) => {
      const thirdParty = (facts.resources?.list ?? []).filter(resource => resource.isThirdParty).length;
      if (thirdParty <= config.scoring.maxThirdPartyResources) return null;
      return (signals(facts).head?.preconnects ?? 0) > 0 ? null : { thirdParty };
    },
  },
  {
    code: 'SLOW_DOM_READY',
    detect: (facts, config) => {
      const domReady = facts.timing?.domReadyMs;
      if (!domReady) return null;
      return domReady > config.scoring.slowDomReadyMs
        ? { domReadyMs: domReady, threshold: config.scoring.slowDomReadyMs }
        : null;
    },
  },
  {
    code: 'NO_ETAG_OR_LASTMOD',
    detect: facts => {
      const headers = facts.http?.headers ?? {};
      if (headers.etag || headers['last-modified']) return null;
      return { cacheControl: headers['cache-control'] ?? null };
    },
  },
];

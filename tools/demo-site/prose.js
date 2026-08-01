/**
 * Distinct body text per page.
 *
 * The first cut of this fixture reused one paragraph block on every page, and
 * the checker correctly reported eight near-duplicates. The fixture was wrong,
 * not the tool. Only `regionalNorth` and `regionalSouth` are meant to pair, and
 * they differ by a single sentence so that an exact hash misses them and SimHash
 * does not.
 *
 * Each topic runs past the thin-content threshold, so a page firing
 * THIN_CONTENT is doing it on purpose rather than by accident.
 */
const TOPICS = {
  parity: [
    'Rillex Bot Vision fetches every URL twice over. The first fetch is plain HTTP with no JavaScript at all, which is precisely what every AI crawler in service today receives when it asks for a page.',
    'The second fetch runs a full headless browser with scripts enabled, which is much closer to what a modern search renderer eventually sees on its second pass through a site.',
    'The gap between those two word counts is the parity figure. A server-rendered page scores near one hundred percent, while a client-rendered one frequently scores under ten.',
    'Parity is not a matter of taste or preference. Text that appears only once scripts have run is readable by a browser and completely invisible to a crawler that does not run them.',
    'The same reasoning applies to stylesheets and scripts. A blocked stylesheet does not stop a page rendering for a visitor, but it changes what a renderer sees, with no visible symptom on your end.',
    'None of this shows up in a browser, which is why it survives so long. Everything looks correct to the person checking, because the person checking is running the scripts.',
  ],
  headParsing: [
    'An HTML parser closes the document head at the first element that belongs to the body. Everything appearing after that point is reparented, so a canonical tag placed below a stray div never takes effect.',
    'The failure is entirely invisible in a source file, because the source still reads exactly as it was written. Only the parsed document shows where the head actually ended.',
    'Analytics snippets that emit markup are the usual culprit here, followed closely by tracking pixels pasted straight into a shared layout template by somebody in a hurry.',
    'The consequence is silent and nothing warns you about it. The tag simply stops working, and the page quietly starts competing with its own parameter variants for the same queries.',
    'Debugging it means opening developer tools and expanding the head node, rather than reading the file. The two disagree, and only one of them is what a crawler acted on.',
    'Once found it is usually a one-line move. The cost is almost entirely in the months before anybody thought to look at the parsed tree rather than the template.',
  ],
  duplication: [
    'A layout template and a page template that both emit a title will produce two of them. Which one a parser keeps depends on where the head ended, which is rarely what anybody intended.',
    'Duplicate canonical links are worse than a single wrong one. Faced with two conflicting values, a search engine discards both of them and chooses a URL entirely on its own.',
    'Robots directives behave differently again, because they combine rather than override. A forgotten noindex therefore beats an index directive added afterwards, however deliberate the second one was.',
    'The pattern behind all of these is nearly always structural. One component renders from a shared layout and another from the page, and nobody notices until something goes missing from an index.',
    'It is worth checking headers as well as markup. An X-Robots-Tag combines with the meta tags on the page, and it is easy to forget that it exists at all.',
    'The fix is to make one of the two a fallback the other overrides, rather than leaving two independent tags to argue with each other on every request.',
  ],
  headers: [
    'Response headers are the cheapest security control a site has and the easiest to leave off, because absolutely nothing breaks when they are missing.',
    'A missing frame-ancestors directive means the page can be loaded invisibly over an attacker interface, so a click intended for their page lands on yours, carrying the visitor session with it.',
    'A version number in a Server header turns vulnerability scanning into a simple lookup. It costs nothing at all to remove and offers precisely nothing in return for keeping it.',
    'Cookie flags matter most on the session cookie, where the absence of any one of Secure, HttpOnly or SameSite is an account-takeover path rather than a hardening gap.',
    'Setting these at the edge rather than per-handler is what makes them stick. Applied route by route, one of them is always forgotten on the route added last week.',
    'None of them affect how a crawler reads the page, which is why an audit that only measures visibility never surfaces them, and why they end up outstanding for years.',
  ],
  schema: [
    'Structured data validates against schema.org long before it earns anything at all. Rich results require specific properties per type, and markup missing them is silently ineligible.',
    'Two blocks of the same singleton type describe one thing twice, potentially with entirely different values. A parser has to guess between them, and the outcome stops being predictable.',
    'An empty property is worse than an absent one, because it can invalidate the block around it while hiding the fact that the field was never populated in the first place.',
    'The url property has to describe the page it sits on. A stale value copied between templates points a parser at a different resource entirely, which costs eligibility outright.',
    'Testing against a validator is not the same as testing for eligibility. One reports whether the syntax parses; only the other reports whether the markup does anything useful.',
    'Most of these faults arrive through a plugin populating whichever fields it happens to have, rather than through anybody deciding that a required property was optional.',
  ],
  images: [
    'Images without width and height attributes cannot have space reserved before they arrive, so everything below them jumps as each one loads. That movement is exactly what layout shift measures.',
    'Lazy loading is not the default behaviour. Without it a browser fetches every single image at load, competing for bandwidth with the content that is actually on screen.',
    'A responsive source set lets a phone download a phone-sized file. Without one, a mobile visitor pays the full transfer cost for pixels the screen physically cannot display.',
    'Modern formats are a straightforward saving with no real trade-off. The same photograph in a newer format is typically a quarter to a third smaller at the same visual quality.',
    'The largest image above the fold is the exception to lazy loading. Deferring that one makes the measured experience worse rather than better, which surprises people regularly.',
    'Alt text is read aloud in full and cannot be skimmed. Past a sentence or so it stops describing anything and becomes a paragraph the listener has to sit through.',
  ],
  hreflang: [
    'An hreflang cluster is only valid when every member declares the whole group, including itself. A set listing the others while omitting the current page is incomplete and therefore ignored.',
    'Search engines disregard incomplete annotations rather than guessing at them, so one missing self-reference discards the work done on every language version of the page at once.',
    'The x-default entry names what to serve when nothing matches at all. Without it, a visitor in an unlisted locale is routed by guesswork rather than by instruction.',
    'Language versions are never duplicates of one another, which is why canonicalising one to another quietly destroys the entire cluster while looking like sensible consolidation.',
    'Every URL in the set has to match character for character with the canonical it refers to. A trailing slash difference is enough to break the reciprocal relationship.',
    'Because the annotations must agree across all members, the fault is almost always systemic. Finding it on one page means finding it on every language version of that page.',
  ],
  anchors: [
    'Anchor text is the part of a page a crawler reads carefully and a person never consciously notices, which is exactly why it degrades over years without anybody seeing it happen.',
    'A link labelled read more describes nothing whatsoever. The destination receives no topical signal, and a screen-reader user pulling up a list of links sees fifteen identical entries.',
    'An icon link with no text, no image alt and no label is announced as simply link. It contributes nothing at all to the page it points at.',
    'Marking an internal link nofollow withholds signal from your own page without redirecting it anywhere else. The technique it came from stopped working in two thousand and nine.',
    'Card components are the usual source. The heading sits outside the anchor and a generic call to action sits inside it, so the link carries the wrong half of the text.',
    'Visually hidden text is the pragmatic fix where a design genuinely requires a short label, and it costs nothing beyond a single span and one utility class.',
  ],
  regionalNorth: [
    'Our engineers cover the northern region from three depots, with same-day dispatch on any request logged before eleven in the morning on a working day.',
    'Every visit begins with a proper site survey. We would far rather spend twenty minutes measuring carefully than send a second van out two days later.',
    'Parts are held locally rather than centrally, which is the entire difference between a repair finished this afternoon and one provisionally booked in for next week.',
    'Contracts run monthly and can be cancelled at any point. We have never once found that a long tie-in improves the service anybody actually receives.',
    'Engineers are employed directly rather than subcontracted, so the person who surveys the site is usually the person who returns to do the work.',
    'We have served the northern region since two thousand and nine.',
  ],
  regionalSouth: [
    'Our engineers cover the southern region from three depots, with same-day dispatch on any request logged before eleven in the morning on a working day.',
    'Every visit begins with a proper site survey. We would far rather spend twenty minutes measuring carefully than send a second van out two days later.',
    'Parts are held locally rather than centrally, which is the entire difference between a repair finished this afternoon and one provisionally booked in for next week.',
    'Contracts run monthly and can be cancelled at any point. We have never once found that a long tie-in improves the service anybody actually receives.',
    'Engineers are employed directly rather than subcontracted, so the person who surveys the site is usually the person who returns to do the work.',
    'We have served the southern region since two thousand and nine.',
  ],
  pagination: [
    'A paginated series that canonicalises to its own first page tells a search engine that pages two onward are duplicates, and that everything listed on them can safely be ignored.',
    'Items linked only from the deeper pages then lose their discovery path entirely, which is precisely how large catalogues quietly shed their long tail over a couple of years.',
    'The fix is unglamorous. Each page in the series canonicalises to itself, and every page stays reachable without needing to run any scripts to get there.',
    'Search engines no longer use the next and previous relations for indexing, but browsers and other crawlers still read them, so there is no good reason to remove them.',
    'The advice that produced this pattern was current around two thousand and thirteen and was withdrawn years ago, which is why it survives mostly in older templates.',
    'A view-all page is the one legitimate exception, provided it genuinely loads in reasonable time rather than shipping four thousand rows to a phone.',
  ],
  csr: [
    'This page writes its entire body from JavaScript after load, which is a perfectly ordinary way to build an application and a distinctly poor way to publish a document.',
    'A browser shows the finished result and gives no hint whatsoever that the raw response was empty. The distinction only appears when something reads the HTML directly.',
    'Every AI crawler currently in service reads that raw HTML and nothing else, so as far as all of them are concerned this page has no content at all.',
    'A rendering search crawler will eventually see it, on a later pass and against a finite budget, which is emphatically not the same thing as seeing it now.',
    'The check for this takes about ten seconds. Request the page without scripts and look for a sentence from the body; if it only appears inside a script tag, nothing else matters.',
    'Fixing it usually means moving the content back to the server rather than rewriting the application, which is a smaller change than most teams expect it to be.',
  ],
  orphan: [
    'Nothing on this site links here at all. The page is listed in the sitemap, which is a hint rather than a route, so a crawler discovering pages by following links never arrives.',
    'A sitemap entry with no supporting internal link is treated as a weak candidate. It has been discovered, but nothing on the site endorses it or explains where it belongs.',
    'The usual cause is structural. The sitemap is generated from the database while the navigation is built by hand, so new content lands in one of them and not the other.',
    'The fix is a single contextual link from wherever the page genuinely belongs, with anchor text that actually describes it rather than pointing at it generically.',
    'It is worth asking whether a page nothing links to deserves to exist. An orphan with no purpose is a candidate for deletion or a redirect rather than a new link.',
    'When it affects one page it is an oversight. When it affects a hundred, it is the publishing process, and adding links one at a time will not keep up.',
  ],
  noindex: [
    'This page carries a noindex directive and is simultaneously listed in the sitemap, which are two directly contradictory instructions issued to the same crawler at the same time.',
    'The sitemap sends a crawler here on every single pass, and the directive makes it discard whatever it finds. That cost is paid repeatedly and buys absolutely nothing.',
    'Search Console reports the combination as an error rather than quietly resolving it, so it stays visible in the coverage report until one side or the other is changed.',
    'Whichever way it is resolved, the generator is usually the thing worth fixing. Filtering on indexability rather than listing every route stops the next page repeating it.',
    'On a large site this is rarely one URL. A whole section is typically marked noindex while the sitemap continues to enumerate every route beneath it.',
    'Crawl budget is finite and this spends it on pages that were never going to be indexed, which is the most avoidable way there is to waste it.',
  ],
  archive: [
    'This archive holds every note published since the project began, in reverse order, with no filtering of any kind applied to what appears here.',
    'Entries are kept verbatim rather than edited after the fact. Where something turned out to be wrong, a correction follows it rather than quietly replacing the original.',
    'Nothing here is paginated by date, because the groupings that turned out to be useful were by subject in almost every case we looked at.',
    'The complete set is also available as a single file, which is usually the faster way to read it if you intend to read more than two or three entries.',
    'Older entries are left exactly as written even where the surrounding advice has moved on, because the record of what was believed at the time has its own value.',
    'There is no comment system, deliberately. Corrections arrive by mail and get folded into the text with attribution where the correction warrants it.',
  ],
  control: [
    'This page exists as a control. It is built the way the rest of this fixture deliberately is not, so a scan of the site contains healthy examples alongside the faulty ones.',
    'If the checker reports a long list of findings here, the checker is wrong, and that is a considerably more useful thing to learn than another confirmed fault would be.',
    'Everything on it is ordinary. One canonical, one title, a description of a sensible length, headings in order, and images that carry their own dimensions.',
    'The point of a control is that it is boring. Nothing about this page is interesting, and that unremarkableness is the entire contribution it makes to the fixture.',
    'It also gives the near-duplicate detection something to be right about, by being genuinely different from every other page rather than a copy with one word changed.',
    'A verification fixture without a control only proves that a tool can produce findings, which is not the same as proving that it produces the right ones.',
  ],
};

export const prose = topic => TOPICS[topic].map(text => `<p>${text}</p>`).join('\n');

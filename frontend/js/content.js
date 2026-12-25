/* Every editable text & image on the customer website.
   Admin → Website content edits these. Defaults below are used until changed. */
window.LM_CONTENT_SCHEMA = [
  {
    group: "Header & announcement", fields: [
      ["announcement", "Announcement bar (blank = hidden)", "text", "Fresh-cut Sunday delivery across Hyderabad communities. Order on WhatsApp — we confirm availability each week."],
      ["navWhatsappLabel", "Header WhatsApp button text", "text", "Order on WhatsApp"],
      ["navReserveLabel", "Header main button text", "text", "Reserve Sunday"],
      ["whatsappPrefill", "WhatsApp pre-filled message", "text", "Hi Let's Meat! I visited your website and would like to place an order."]
    ]
  },
  {
    group: "Hero (top of home page)", fields: [
      ["heroImage", "Hero background image", "image", "assets/hero-mutton.jpg"],
      ["heroEyebrow", "Small label above title", "text", "Hyderabad's Sunday mutton ritual"],
      ["heroTitle1", "Title line 1", "text", "From the farm."],
      ["heroTitle2", "Title line 2 (gold italic)", "text", "Not the freezer."],
      ["heroText", "Paragraph", "textarea", "Pre-ordered. Fresh-cut Sunday morning. Delivered to your gated community within hours-never frozen, never stockpiled. A weekly ritual, engineered for Hyderabad."],
      ["heroCta1", "Main button", "text", "Reserve Sunday Order →"],
      ["heroCta2", "WhatsApp button", "text", "Order on WhatsApp"],
      ["heroMetaLeft", "Bottom-left strip", "text", "Pre-order · Order on WhatsApp · Route-optimised"],
      ["heroMetaRight", "Bottom-right strip", "text", "100% fresh-cut · 0 frozen stock · 4.2k+ communities"]
    ]
  },
  {
    group: "Order window (weekly ritual)", fields: [
      ["ritualEyebrow", "Small label", "text", "The weekly ritual"],
      ["ritualTitle1", "Title start", "text", "Freshness through"],
      ["ritualTitleItalic", "Title italic word", "text", "planning"],
      ["ritualTitle2", "Title end", "text", ", not warehousing."],
      ["ritualText", "Short paragraph", "textarea", "One order window a week. We buy only what our communities have ordered-nothing sits in a freezer."],
      ["windowOpenLabel", "Opens label", "text", "Orders open"],
      ["windowOpenNote", "Opens note", "text", "Pick your cut, weight and Sunday slot."],
      ["windowCloseLabel", "Closes label", "text", "Orders close"],
      ["windowCloseNote", "Closes note", "text", "We seal the week's demand. No late additions."],
      ["windowSundayLabel", "Sunday label", "text", "Your Sunday"],
      ["windowSundayNote", "Sunday note", "text", "Delivered to your community."]
    ]
  },
  {
    group: "Cuts section", fields: [
      ["cutsEyebrow", "Small label", "text", "A curated four"],
      ["cutsTitle", "Title", "text", "Four cuts. Done"],
      ["cutsTitleItalic", "Title italic word", "text", "right"],
      ["cutsText", "Side paragraph", "textarea", "We don't do everything. We do the cuts a Hyderabadi kitchen actually needs-and we do them better than anyone in your community."],
      ["cutsTag", "Card tag", "text", "Limited · Sunday only"]
    ]
  },
  {
    group: "Freshness promise", fields: [
      ["freshImage", "Photo", "image", "assets/butcher.jpg"],
      ["freshCaptionLabel", "Photo caption label", "text", "Cut at dawn"],
      ["freshCaption", "Photo caption", "text", "The first cut of the day is the cut that reaches you."],
      ["freshEyebrow", "Small label", "text", "The freshness promise"],
      ["freshTitle1", "Title start", "text", "No freezer."],
      ["freshTitleItalic", "Title gold italic", "text", "No warehouse."],
      ["freshTitle2", "Title end", "text", "No overnight stock."],
      ["freshText", "Paragraph", "textarea", "We don't hold inventory because we don't need to. Every kilo is sourced against confirmed orders, cut on Sunday morning, and on its way to your kitchen the same day."],
      ["fresh1t", "Point 1 title", "text", "Sourced after demand"], ["fresh1d", "Point 1 text", "text", "Procurement begins only after Saturday 9 PM order close."],
      ["fresh2t", "Point 2 title", "text", "Cut Sunday morning"], ["fresh2d", "Point 2 text", "text", "Fresh hand-cuts begin at dawn — no day-old meat."],
      ["fresh3t", "Point 3 title", "text", "Hours, not days"], ["fresh3d", "Point 3 text", "text", "From block to doorstep within the same Sunday."],
      ["fresh4t", "Point 4 title", "text", "Zero frozen inventory"], ["fresh4d", "Point 4 text", "text", "We never freeze, brine or treat. Period."]
    ]
  },
  {
    group: "Community delivery", fields: [
      ["delEyebrow", "Small label", "text", "Community delivery"],
      ["delTitle1", "Title start", "text", "We deliver"],
      ["delTitleItalic", "Title italic", "text", "community by community"],
      ["delTitle2", "Title end", "text", "— not order by order."],
      ["delText", "Paragraph", "textarea", "Orders are grouped by gated community. Sunday routes are optimised cluster-first — so the mutton reaches you in hours, not in the heat of a delivery rider zig-zagging the city."],
      ["delStat1", "Stat 1 number", "text", "300+"], ["delStat1l", "Stat 1 label", "text", "Flats minimum"],
      ["delStat2", "Stat 2 number (blank = society count)", "text", "4,200+"], ["delStat2l", "Stat 2 label", "text", "Hyderabad communities"],
      ["delStat3", "Stat 3 number", "text", "< 4 hrs"], ["delStat3l", "Stat 3 label", "text", "Cut to doorstep"],
      ["delQuote", "Quote", "text", "\"Smarter delivery means fresher meat.\""]
    ]
  },
  {
    group: "Community buying", fields: [
      ["cbEyebrow", "Small label", "text", "Community buying"],
      ["cbTitle1", "Title line 1", "text", "Buy together."],
      ["cbTitleItalic", "Title line 2 (italic)", "text", "Save together."]
    ]
  },
  {
    group: "Testimonials", fields: [
      ["tEyebrow", "Small label", "text", "A Sunday tradition"],
      ["tTitle1", "Title start", "text", "What families in your"], ["tTitleItalic", "Title gold italic", "text", "community"], ["tTitle2", "Title end", "text", "are saying."],
      ["t1q", "Quote 1", "textarea", "It actually tastes like the mutton my mother used to bring from the village. Fresh, clean, no smell."], ["t1n", "Name 1", "text", "Anjali R."], ["t1p", "Community 1", "text", "Aparna Sarovar, Nallagandla"],
      ["t2q", "Quote 2", "textarea", "Our entire WhatsApp group orders together every Friday. Sunday biryani has become a community event."], ["t2n", "Name 2", "text", "Vikram S."], ["t2p", "Community 2", "text", "My Home Avatar, Kokapet"],
      ["t3q", "Quote 3", "textarea", "Finally a brand that respects my time and my kitchen. Pre-order Friday, fresh delivery Sunday. Done."], ["t3n", "Name 3", "text", "Sneha M."], ["t3p", "Community 3", "text", "Prestige High Fields, Financial District"]
    ]
  },
  {
    group: "Journal & final call-to-action", fields: [
      ["jEyebrow", "Journal label", "text", "From the journal"], ["jTitle", "Journal title", "text", "Stories from the"], ["jTitleItalic", "Journal italic word", "text", "block"],
      ["finalImage", "Final section background", "image", "assets/curry.jpg"],
      ["finalEyebrow", "Small label", "text", "Your Sunday is waiting"],
      ["finalTitle1", "Title line 1", "text", "Order your Sunday"], ["finalTitle2", "Title line 2 (gold italic)", "text", "on WhatsApp."],
      ["finalText", "Paragraph", "textarea", "Message us on WhatsApp, we confirm your order, and Sunday arrives fresh. Skip the freezer aisle — join the ritual."],
      ["finalCta2", "Second button", "text", "Bring Let's Meat to Your Community"]
    ]
  },
  {
    group: "Footer", fields: [
      ["footTag", "Footer tagline", "text", "From the farm. Not the freezer."],
      ["footText", "Footer paragraph", "textarea", "Hyderabad's Sunday mutton ritual, engineered for gated communities — fresh-cut, pre-ordered, route-delivered."],
      ["footAreas", "Serving areas (one per line)", "textarea", "Gachibowli · Kondapur\nKokapet · Manikonda\nFinancial District\nNallagandla · Tellapur\nNarsingi · Puppalaguda"],
      ["footFine", "Bottom-right line", "text", "FSSAI Registered · Hyderabad, India"]
    ]
  },
  {
    group: "Sign-in screen", fields: [
      ["loginTitle", "Title", "text", "Sign in to order"],
      ["loginText", "Text", "text", "We'll send a one-time code to your WhatsApp number."],
      ["loginButton", "Button", "text", "Send WhatsApp OTP"]
    ]
  },
  {
    group: "Community onboarding page", fields: [
      ["obEyebrow", "Small label", "text", "Community onboarding"],
      ["obTitle1", "Title start", "text", "Bring Let's Meat to your"], ["obTitleItalic", "Title gold italic", "text", "community"],
      ["obText", "Paragraph", "textarea", "We partner with gated communities of 100+ flats across Hyderabad — giving residents dedicated Sunday slots, group ordering convenience, and the freshest mutton in the city."],
      ["ob1t", "Card 1 title", "text", "Dedicated Sunday slot"], ["ob1d", "Card 1 text", "text", "Your community gets its own pre-cut delivery window."],
      ["ob2t", "Card 2 title", "text", "Group ordering"], ["ob2d", "Card 2 text", "text", "One Friday push in your WhatsApp group. Done."],
      ["ob3t", "Card 3 title", "text", "Community rewards"], ["ob3d", "Card 3 text", "text", "Hit your weekend target together and every buyer earns wallet credit."]
    ]
  }
];

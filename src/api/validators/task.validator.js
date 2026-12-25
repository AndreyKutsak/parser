const Joi = require("joi");

const fieldSchema = Joi.object({
  selector: Joi.string().allow("", null).default(null),
  selectorType: Joi.string().valid("css", "xpath").default("css"),
  attr: Joi.string().allow(null, "").default(null),
  transform: Joi.alternatives(
    Joi.string(),
    Joi.array().items(Joi.string()),
  ).allow(null),
  multiple: Joi.boolean().default(false),
  monitor: Joi.boolean().default(false),
  type: Joi.string().allow("", null).default(null),
  pattern: Joi.string().allow("", null).default(null),
  follow: Joi.boolean().default(false),
  urlTemplate: Joi.string().allow("", null).default(null),
  subJsonPath: Joi.string().allow("", null).default(null),
  jsonFields: Joi.array().items(Joi.object({
    path:      Joi.string().required(),
    key:       Joi.string().allow("", null).default(null),
    format:    Joi.string().valid("join", "join_semi", "join_nl", "first", "count", "json", "template").default("join"),
    separator: Joi.string().allow("", null).default(null),
    template:  Joi.string().allow("", null).default(null),
  })).default([]),
  subSelectors: Joi.any().default({}),
});

// Попередній запит (сесія / CSRF-токен) — див. core/parser/pre-request.js
const preRequestSchema = Joi.object({
  enabled: Joi.boolean().default(true),
  url: Joi.string().uri().allow("", null).default(null),
  vars: Joi.array().items(Joi.object({
    name:     Joi.string().pattern(/^[\p{L}\p{N}_-]+$/u).max(50).required(),
    selector: Joi.string().allow("", null).default(null),
    attr:     Joi.string().allow("", null).default(null),
    regex:    Joi.string().allow("", null).default(null),
  }).or("selector", "regex")).max(20).default([]),
}).default({});

// Підрахунок кількості замовлень за день — бінарним пошуком меж дня (order-counter.service.js)
const orderCountSchema = Joi.object({
  enabled:   Joi.boolean().default(false),
  url:       Joi.string().uri().allow("", null).default(null),
  method:    Joi.string().valid("GET", "POST").default("GET"),
  orderIdVar: Joi.string().pattern(/^[\w-]+$/).max(50).default("orderId"),
  headers:   Joi.object().pattern(Joi.string(), Joi.string()).default({}),
  body: Joi.object({
    format: Joi.string().valid("json", "form", "raw").default("json"),
    data: Joi.alternatives(Joi.string(), Joi.object()).allow(null).default(null),
  }).default({}),
  // Витяг дати: HTML (селектор+атрибут+regex) або JSON (шлях); jsonHtmlField — розгорнути HTML із JSON
  jsonHtmlField: Joi.string().allow("", null).default(null),
  dateSelector:  Joi.string().allow("", null).default(null),
  dateAttr:      Joi.string().allow("", null).default(null),
  dateRegex:     Joi.string().allow("", null).default(null),
  dateJsonPath:  Joi.string().allow("", null).default(null),
  // Ознаки «не знайдено» та ліміту частоти (regex по тексту відповіді; у ліміті 1-ша група — секунди)
  notFoundPattern:  Joi.string().allow("", null).default(null),
  rateLimitPattern: Joi.string().allow("", null).default(null),
  rateLimitRetries: Joi.number().integer().min(0).max(20).default(5),
  // Діапазон пошуку
  anchorId: Joi.alternatives(Joi.number().integer().min(1), Joi.string().pattern(/^\d+$/)).allow(null).default(null),
  minId:    Joi.alternatives(Joi.number().integer().min(1), Joi.string().pattern(/^\d+$/)).allow(null).default(null),
  nudgeSpan: Joi.number().integer().min(1).max(100).default(8),
  maxProbes: Joi.number().integer().min(10).max(5000).default(400),
  // Дати: 'today' | 'yesterday' | 'dd.mm.yyyy'
  dates: Joi.array().items(Joi.string().max(20)).default(["today"]),
  // Після підрахунку пройти кожен номер доби і зберегти інформацію про замовлення
  // (поля — selectors.fields задачі, застосовуються до HTML відповіді)
  collectDetails: Joi.boolean().default(false),
  // Поля товару (multiple) — замовлення розгортається в рядок на кожен товар
  itemFields: Joi.array().items(Joi.string().max(100)).default([]),
  // Пауза між запитами підрахунку, секунди: випадково від pauseMin до pauseMax (до 1 год).
  // Не задано — використовується options.delay
  // range — пошук меж доби і підрахунок; sequential — обхід вгору від lastOrderId до кінця існуючих
  mode: Joi.string().valid("range", "sequential").default("range"),
  // sequential: номер, після якого почати; після прогону — останнє збережене замовлення
  lastOrderId: Joi.alternatives(Joi.number().integer().min(0), Joi.string().pattern(/^\d+$/)).allow(null, "").default(null),
  pauseMin: Joi.number().min(0).max(3600).allow(null).default(null),
  pauseMax: Joi.number().min(0).max(3600).allow(null).default(null),
}).default({});

const paginationSchema = Joi.object({
  enabled: Joi.boolean().default(false),
  type: Joi.string()
    .valid("next-button", "page-number", "load-more", "scroll", "url-pattern")
    .default("next-button"),
  selector: Joi.string().allow("", null),
  urlPattern: Joi.string().allow("", null),
  startPage: Joi.number().integer().min(1).default(1),
  maxPages: Joi.number().integer().min(1).max(1000).default(10),
});

const requestSchema = Joi.object({
  url: Joi.string().required(),
  method: Joi.string().valid("GET", "POST").default("GET"),
  body: Joi.object({
    format: Joi.string().valid("json", "form", "raw").default("json"),
    data: Joi.alternatives(Joi.string(), Joi.object(), Joi.number())
      .allow(null)
      .default(null),
  }).default({}),
  headers: Joi.object().pattern(Joi.string(), Joi.string()).default({}),
  cookies: Joi.string().allow("", null).default(null),
  selectors: Joi.object({
    item: Joi.string().allow("", null).default(null),
    fields: Joi.object()
      .pattern(Joi.string().max(100), fieldSchema)
      .default({}),
  }).default({}),
});

const createTaskSchema = Joi.object({
  name: Joi.string().trim().min(2).max(200).required(),
  url: Joi.string().uri().allow("", null).optional(),
  engine: Joi.string().valid("static", "dynamic").default("static"),
  requests: Joi.array().items(requestSchema).default([]),

  // У режимі підрахунку замовлень (options.orderCount.enabled) селектори не потрібні —
  // тому required знято, а обов'язковість item/fields перевіряється нижче через .custom().
  selectors: Joi.object({
    item: Joi.string().allow("", null).default(null),
    fields: Joi.object()
      .pattern(Joi.string().max(100), fieldSchema)
      .default({}),
    linkSelector: Joi.string().allow("", null).default(null),
    detailFields: Joi.object()
      .pattern(Joi.string().max(100), fieldSchema)
      .default({}),
    keyField: Joi.string().allow("", null).default(null),
  }).default({}),

  pagination: paginationSchema.default({}),

  schedule: Joi.object({
    enabled: Joi.boolean().default(false),
    cron: Joi.string().allow("", null).default(null).when("enabled", {
      is: true,
      then: Joi.string().min(1).required(),
    }),
    runOnce: Joi.boolean().default(false),
  }).default({}),

  proxy: Joi.object({
    enabled: Joi.boolean().default(false),
    rotate: Joi.boolean().default(true),
    perRequest: Joi.boolean().default(false),
    pool: Joi.string().valid("all", "proxy", "vpn").default("all"),
    proxyId: Joi.string().hex().length(24).allow(null),
    // Паралельно по проксі (див. task.model proxy.parallel)
    parallel: Joi.object({
      enabled: Joi.boolean().default(false),
      proxyIds: Joi.array().items(Joi.string().hex().length(24)).max(200).default([]),
      maxLanes: Joi.number().integer().min(1).max(200).allow(null).default(null),
      pauseMin: Joi.number().min(0).max(3600).allow(null).default(null),
      pauseMax: Joi.number().min(0).max(3600).allow(null).default(null),
    }).default({}),
  }).default({}),

  options: Joi.object({
    timeout: Joi.number().integer().min(1000).max(120000).default(30000),
    retries: Joi.number().integer().min(0).max(10).default(3),
    delay: Joi.number().integer().min(0).max(30000).default(1000),
    followDelay: Joi.number().integer().min(0).max(30000).default(0),
    detailConcurrency: Joi.number().integer().min(1).max(20).default(3),
    // Потоків для списку запитів; задано — між запитами потоку пауза delay…2×delay
    requestConcurrency: Joi.number().integer().min(1).max(10).allow(null).default(null),
    headers: Joi.object().pattern(Joi.string(), Joi.string()).default({}),
    cookies: Joi.string().allow("", null),
    antiBot: Joi.boolean().default(true),
    ajaxHeader: Joi.boolean().default(false),
    jsonHtmlField: Joi.string().allow("", null).default(null),
    jsonPath: Joi.string().allow("", null).default(null),
    preRequest: preRequestSchema,
    orderCount: orderCountSchema,
    crawl: Joi.object({
      enabled: Joi.boolean().default(false),
      selector: Joi.string().allow("", null).default("a[href]"),
      urlTemplate: Joi.string().allow("", null).default(null),
      jsonPath: Joi.string().allow("", null).default(null),
      maxDepth: Joi.number().integer().min(0).max(100).default(3),
      maxRequests: Joi.number().integer().min(0).default(0),
      sameOrigin: Joi.boolean().default(true),
    }).default({}),
  }).default({}),

  notification: Joi.object({
    enabled: Joi.boolean().default(false),
    url: Joi.string().uri().allow("", null).default(null),
    method: Joi.string().valid("POST", "PUT", "PATCH", "GET").default("POST"),
    headers: Joi.object().pattern(Joi.string(), Joi.string()).default({}),
  }).default({}),

  subTasks: Joi.object({
    enabled: Joi.boolean().default(false),
    intervalMinutes: Joi.number().integer().min(1).max(525600).default(60),
    cron: Joi.string().allow("", null).default(null),
  }).default({}),

  rules: Joi.array().items(Joi.object({
    field:       Joi.string().required(),
    operator:    Joi.string().valid('contains','not_contains','equals','not_equals','starts_with','ends_with','regex','empty','not_empty','gt','lt').default('contains'),
    value:       Joi.string().allow('', null).default(''),
    action:      Joi.string().valid('skip', 'set_field').default('skip'),
    targetField: Joi.string().allow('', null).default(null),
    targetValue: Joi.string().allow('', null).default(null),
  })).default([]),

  tags: Joi.array().items(Joi.string().max(50)).default([]),
})
  // Поза режимом підрахунку замовлень селектор контейнера й хоча б одне поле — обов'язкові.
  .custom((value, helpers) => {
    if (value?.options?.orderCount?.enabled) {
      if (!value.options.orderCount.url) {
        return helpers.message("options.orderCount.url is required when orderCount.enabled");
      }
      return value;
    }
    if (!value?.selectors?.item) {
      return helpers.message("selectors.item is required (container CSS selector)");
    }
    const fields = value.selectors.fields || {};
    if (!Object.keys(fields).length) {
      return helpers.message("selectors.fields must have at least one field");
    }
    return value;
  }, "selectors-required-unless-orderCount");

const updateTaskSchema = createTaskSchema.fork(
  ["name", "url", "selectors"],
  (s) => s.optional(),
);

// Проксі для разових запитів із токеном (/preview, /raw-login)
const requestProxySchema = Joi.object({
  enabled: Joi.boolean().default(false),
  rotate: Joi.boolean().default(true),
  pool: Joi.string().valid("all", "proxy", "vpn").default("all"),
  proxyId: Joi.string().hex().length(24).allow(null).default(null),
});

const previewSchema = Joi.object({
  url: Joi.string().uri().required(),
  engine: Joi.string().valid("static", "dynamic").default("static"),

  selectors: Joi.object({
    item: Joi.string().allow("", null).default(null),
    fields: Joi.object()
      .pattern(Joi.string().max(100), fieldSchema)
      .min(1)
      .required()
      .messages({
        "any.required": "selectors.fields must have at least one field",
      }),
  }).required(),

  proxy: requestProxySchema.default({}),

  // Reuse a saved SiteAuth's stored cookies (same mechanism real task runs use) —
  // lets the preview/test endpoint verify parsing against login-protected sites
  // without pasting cookies manually into options.cookies.
  siteAuth: Joi.string().hex().length(24).allow(null).default(null),

  options: Joi.object({
    method: Joi.string().valid("GET", "POST").default("GET"),
    body: Joi.object({
      format: Joi.string().valid("json", "form", "raw").default("json"),
      data: Joi.alternatives(Joi.string(), Joi.object(), Joi.number())
        .allow(null)
        .default(null),
    }).default({}),
    headers: Joi.object().pattern(Joi.string(), Joi.string()).default({}),
    cookies: Joi.string().allow("", null).default(null),
    antiBot: Joi.boolean().default(true),
    timeout: Joi.number().integer().min(1000).max(60000).default(20000),
    jsonHtmlField: Joi.string().allow("", null).default(null),
    jsonPath: Joi.string().allow("", null).default(null),
    preRequest: preRequestSchema,
  }).default({}),
});

// Решту полів (url, method, requestFields, successPattern) перевіряє сам контролер
const rawLoginSchema = Joi.object({
  proxy: requestProxySchema.allow(null),
}).unknown(true);

const validate = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.body, {
    abortEarly: false,
    stripUnknown: true,
  });
  if (error) {
    return res.status(400).json({
      success: false,
      message: "Validation error",
      errors: error.details.map((d) => ({
        field: d.path.join("."),
        message: d.message,
      })),
    });
  }
  req.body = value;
  next();
};

module.exports = {
  validateCreate: validate(createTaskSchema),
  validateUpdate: validate(updateTaskSchema),
  validatePreview: validate(previewSchema),
  validateRawLogin: validate(rawLoginSchema),
};

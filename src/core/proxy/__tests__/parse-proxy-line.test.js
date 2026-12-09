jest.mock("../../../db/repositories/proxy.repository", () => ({}));
jest.mock("../../../utils/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { parseProxyLine } = require("../proxy.manager");

// Форма імпорту завжди шле ці поля, навіть порожні
const FORM = { protocol: "http", username: "", password: "" };

describe("parseProxyLine", () => {
  test("host:port", () => {
    expect(parseProxyLine("1.2.3.4:8080", FORM)).toEqual({ protocol: "http", host: "1.2.3.4", port: 8080 });
  });

  test("host:port:user:pass — порожні поля форми не перетирають логін/пароль", () => {
    expect(parseProxyLine("1.2.3.4:8080:bob:secret", FORM)).toEqual({
      protocol: "http", host: "1.2.3.4", port: 8080, username: "bob", password: "secret",
    });
  });

  test("пароль із двокрапкою не обрізається", () => {
    expect(parseProxyLine("1.2.3.4:8080:bob:a:b:c", FORM).password).toBe("a:b:c");
  });

  test("user:pass@host:port без схеми", () => {
    expect(parseProxyLine("bob:secret@1.2.3.4:8080", FORM)).toMatchObject({ host: "1.2.3.4", port: 8080, username: "bob", password: "secret" });
  });

  test("socks5://user:pass@host:port — протокол з рядка, не з форми", () => {
    expect(parseProxyLine("socks5://bob:secret@proxy.example.com:1080", FORM)).toEqual({
      protocol: "socks5", host: "proxy.example.com", port: 1080, username: "bob", password: "secret",
    });
  });

  test("URL-кодовані логін/пароль декодуються (інакше engine закодує вдруге → 407)", () => {
    expect(parseProxyLine("http://user%40mail:p%40ss%3Aw@1.2.3.4:3128", FORM)).toMatchObject({ username: "user@mail", password: "p@ss:w" });
  });

  test("пароль із @ у форматі без схеми", () => {
    expect(parseProxyLine("bob:p@ss@1.2.3.4:8080", FORM)).toMatchObject({ username: "bob", password: "p@ss", host: "1.2.3.4" });
  });

  test("логін/пароль за замовчуванням — тільки якщо в рядку їх немає", () => {
    const d = { protocol: "http", username: "def", password: "defpass" };
    expect(parseProxyLine("1.2.3.4:8080", d)).toMatchObject({ username: "def", password: "defpass" });
    expect(parseProxyLine("1.2.3.4:8080:bob:secret", d)).toMatchObject({ username: "bob", password: "secret" });
  });

  test("\\r з Windows-вставки й пробіли", () => {
    expect(parseProxyLine("  1.2.3.4:8080:bob:secret\r", FORM)).toMatchObject({ username: "bob", password: "secret" });
  });

  test.each(["", "# коментар", "1.2.3.4", "1.2.3.4:abc", "1.2.3.4:99999", "ftp://1.2.3.4:21", "1.2.3.4:8080:bob"])(
    "некоректний рядок %p → null",
    (l) => expect(parseProxyLine(l, FORM)).toBeNull(),
  );
});

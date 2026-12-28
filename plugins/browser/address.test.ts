import { expect, test } from "bun:test";
import { localSiteUrl } from "@inf.codes/mobile-bridge";
import { bareSites, localAddress } from "./address";

test("the address bar keeps paths, repeated parameters, encoded bytes and fragments", () => {
  for (const [input, expected] of [
    [" 3000 ", "http://localhost:3000/"],
    ["localhost:3000/orders?x=1#item", "http://localhost:3000/orders?x=1#item"],
    [
      "127.0.0.1:8080/a%2Fb?x=1&x=2#c%20d",
      "http://127.0.0.1:8080/a%2Fb?x=1&x=2#c%20d",
    ],
    [
      "HTTPS://LOCALHOST?q=http://example.test/",
      "https://localhost/?q=http://example.test/",
    ],
    ["127.0.0.1", "http://127.0.0.1/"],
    [
      "localhost:3000/путь с пробелом",
      "http://localhost:3000/%D0%BF%D1%83%D1%82%D1%8C%20%D1%81%20%D0%BF%D1%80%D0%BE%D0%B1%D0%B5%D0%BB%D0%BE%D0%BC",
    ],
  ]) {
    expect(localAddress(input)).toBe(expected);
    expect(localSiteUrl(expected)).toBe(true);
  }
});

test("reject ambiguous authorities before the URL parser can reinterpret them", () => {
  for (const input of [
    "",
    "0",
    "65536",
    "3000/path",
    "example.test",
    "localhost.example:8080",
    "http://127.0.0.1:0/",
    "http://127.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://127.0.0.2/",
    "http://192.168.1.1/",
    "http://[::1]/",
    "http://@localhost/",
    "http://localhost:123@host.test/",
    "https://user:pass@127.0.0.1/",
    "https://localhost//other.test/",
    "https://localhost/..//other.test",
    "http://localhost/\\site",
    "http://local\nhost/",
    "file:///test",
    "ws://localhost:3000/",
    `localhost/${"a".repeat(4090)}`,
  ])
    expect(localAddress(input)).toBeUndefined();
});

test("bare sites stop at sentence punctuation and keep balanced URL parentheses", () => {
  const text =
    "Готово, открой localhost:3000/orders?x=1#item.\n(127.0.0.1:8080/a(b)). «localhost:4000/foo»!";
  expect(
    [...bareSites(text)].map(({ start, end, url }) => [
      text.slice(start, end),
      url,
    ]),
  ).toEqual([
    ["localhost:3000/orders?x=1#item", "http://localhost:3000/orders?x=1#item"],
    ["127.0.0.1:8080/a(b)", "http://127.0.0.1:8080/a(b)"],
    ["localhost:4000/foo", "http://localhost:4000/foo"],
  ]);
  const long = "x".repeat(12_000);
  for (const text of [
    "api.localhost:3000/ localhost:3000.evil.test/ localhost:3000@evil.test",
    "localhost:0 127.0.0.1:65536 localhost:3000//example.test",
    "user@localhost:3000 git@127.0.0.1:3000/foo ../localhost:3000",
    "https://example.test/localhost:3000/?next=127.0.0.1:8000",
    "http://localhost:3000/ https://127.0.0.1:3000/",
    `localhost:3000/${long} ${long}.localhost:3000`,
  ])
    expect([...bareSites(text)]).toEqual([]);
});

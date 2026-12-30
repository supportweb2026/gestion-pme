import { test } from "node:test";
import assert from "node:assert/strict";
import { agreedDiscount, checkAgreedDiscount, DEFAULT_PRODUCT_DOMAINS, offerOf, parseDomains, productDomains, switchClientDiscount } from "../src/shared/catalog.ts";
import type { InvoiceLine } from "../src/shared/invoice.ts";

test("domaines : défauts, liste de l'entreprise nettoyée", () => {
  assert.deepEqual(productDomains({}), [...DEFAULT_PRODUCT_DOMAINS]);
  assert.deepEqual(productDomains({ product_domains: [" Vidéo ", "vidéo", "", 3, "Print"] }), ["Vidéo", "Print"]);
  assert.deepEqual(parseDomains("Vidéo\n\n  Web  \nweb"), ["Vidéo", "Web"]);
});

test("formule : seules les deux valeurs connues", () => {
  assert.equal(offerOf({ offer: "annual" }), "annual");
  assert.equal(offerOf({ offer: "one_off" }), "one_off");
  assert.equal(offerOf({ offer: "x" }), "");
  assert.equal(offerOf(undefined), "");
});

test("remise convenue : lecture et saisie bornées", () => {
  assert.equal(agreedDiscount({ data: { agreed_discount: 12.5 } }), 12.5);
  assert.equal(agreedDiscount({ data: { agreed_discount: 150 } }), 0);
  assert.equal(agreedDiscount({ data: { agreed_discount: "abc" } }), 0);
  assert.equal(agreedDiscount(null), 0);
  assert.deepEqual(checkAgreedDiscount(""), { value: 0 });
  assert.deepEqual(checkAgreedDiscount("7,5 %"), { value: 7.5 });
  assert.ok("error" in checkAgreedDiscount("101"));
  assert.ok("error" in checkAgreedDiscount("-1"));
});

test("changement de client : la remise convenue suit, une remise saisie à la main reste", () => {
  const l = (discount?: number, extra: Partial<InvoiceLine> = {}): InvoiceLine => ({ label: "x", qty: 1, unitPrice: 100, vatRate: 18, discount, ...extra });
  const lines = [l(10), l(5), l(), l(10, { section: true }), l(10, { depositInvoiceId: "fa-1", unitPrice: -50 })];
  const out = switchClientDiscount(lines, 10, 15);
  assert.deepEqual(out.map((x) => x.discount), [15, 5, undefined, 10, 10]);
  // Nouveau document : de « aucune remise » à la remise du client.
  assert.deepEqual(switchClientDiscount([l(), l(3)], 0, 8).map((x) => x.discount), [8, 3]);
  // Vers un client sans remise : la remise convenue disparaît.
  assert.deepEqual(switchClientDiscount([l(8)], 8, 0).map((x) => x.discount), [undefined]);
});

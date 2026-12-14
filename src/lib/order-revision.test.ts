import { describe, expect, it } from "vitest";
import {
  describeRevisionChange,
  diffOrderLines,
  readCartRevisions,
  revisedOrderIdsFor,
} from "./order-revision";

const line = (product_id: string, product_name: string, quantity: number) => ({
  product_id,
  product_name,
  quantity,
});

describe("diffOrderLines", () => {
  it("reports added, removed and changed lines, and leaves unchanged ones out", () => {
    const changes = diffOrderLines(
      [line("a", "Amoxil Syrup", 5), line("b", "Brufen 400", 3), line("c", "Coartem", 2)],
      [line("a", "Amoxil Syrup", 4), line("c", "Coartem", 2), line("d", "Diclofenac Gel", 1)],
    );
    expect(changes).toEqual([
      { kind: "changed", productId: "a", name: "Amoxil Syrup", from: 5, to: 4 },
      { kind: "removed", productId: "b", name: "Brufen 400", quantity: 3 },
      { kind: "added", productId: "d", name: "Diclofenac Gel", quantity: 1 },
    ]);
  });

  it("adds up a product split over two lines before comparing", () => {
    expect(
      diffOrderLines(
        [line("a", "Amoxil Syrup", 2), line("a", "Amoxil Syrup", 3)],
        [line("a", "Amoxil Syrup", 5)],
      ),
    ).toEqual([]);
  });

  it("describes each change in one line", () => {
    expect(
      describeRevisionChange({ kind: "changed", productId: "a", name: "Amoxil", from: 5, to: 4 }),
    ).toBe("Amoxil: 5 → 4");
    expect(
      describeRevisionChange({ kind: "removed", productId: "b", name: "Brufen", quantity: 3 }),
    ).toBe("Removed: Brufen (was 3)");
    expect(
      describeRevisionChange({ kind: "added", productId: "d", name: "Gel", quantity: 1 }),
    ).toBe("Added: Gel × 1");
  });
});

describe("cart revisions", () => {
  it("ignores malformed stored values", () => {
    expect(readCartRevisions(null)).toEqual({});
    expect(readCartRevisions("not json")).toEqual({});
    expect(readCartRevisions("[1,2]")).toEqual({});
    expect(
      readCartRevisions(
        JSON.stringify({ w1: { orderId: "o1", orderNumber: "ORD-1" }, w2: { orderId: 3 } }),
      ),
    ).toEqual({ w1: { orderId: "o1", orderNumber: "ORD-1" } });
  });

  it("sends only the orders whose wholesaler is still in the cart", () => {
    const revisions = {
      w1: { orderId: "o1", orderNumber: "ORD-1" },
      w2: { orderId: "o2", orderNumber: "ORD-2" },
    };
    expect(revisedOrderIdsFor(revisions, ["w2", "w3"])).toEqual(["o2"]);
    expect(revisedOrderIdsFor(revisions, [])).toEqual([]);
  });
});

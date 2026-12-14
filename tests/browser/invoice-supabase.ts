// Disconnected stub for the invoice numbering fixture: no network, invented data only.
const numbering: Record<string, unknown> = {
  "new-wholesaler": {
    invoice_code: "SMW",
    issued: 0,
    locked: false,
    can_change: true,
    next_invoice: "SMW-INV-000001",
  },
  "busy-wholesaler": {
    invoice_code: "BWS",
    issued: 12,
    locked: true,
    can_change: false,
    next_invoice: "BWS-INV-000013",
  },
};

export const supabase = {
  auth: { getSession: async () => ({ data: { session: null } }) },
  rpc: async (name: string, args: Record<string, unknown>) => {
    if (name === "get_invoice_numbering")
      return { data: numbering[String(args.p_business_id)] ?? null, error: null };
    if (name === "set_invoice_code") {
      const current = numbering[String(args.p_business_id)] as Record<string, unknown>;
      current.invoice_code = args.p_code;
      current.next_invoice = `${args.p_code}-INV-000001`;
      return { data: args.p_code, error: null };
    }
    return { data: [], error: null };
  },
  from: () => {
    const chain = {
      select: () => chain,
      in: () => chain,
      not: async () => ({ data: [], error: null }),
    };
    return chain;
  },
};

const encoder = new TextEncoder();

/** AES-GCM nonce length in bytes. */
const IV_BYTES = 12;

/** Encrypts texts with a key made from the server's secret. */
export interface Sealer {
  /** `nonce || ciphertext`, bound to `context`: it opens for no other. */
  seal(context: string, text: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Rejects when it was sealed with another secret, for another context, or was changed. */
  open(context: string, sealed: Uint8Array): Promise<string>;
}

/**
 * Derives an AES-256-GCM key from the server's secret with HKDF-SHA256.
 *
 * @param purpose - Keeps the keys of different uses apart, such as `job cookies v1`.
 */
export const makeSealer = async (secret: string, purpose: string): Promise<Sealer> => {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("hoard"),
      info: encoder.encode(purpose),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const algorithm = (context: string, iv: Uint8Array<ArrayBuffer>) => ({
    name: "AES-GCM",
    iv,
    additionalData: encoder.encode(context),
  });
  return {
    seal: async (context, text) => {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const sealed = await crypto.subtle.encrypt(algorithm(context, iv), key, encoder.encode(text));
      return new Uint8Array([...iv, ...new Uint8Array(sealed)]);
    },
    open: async (context, sealed) => {
      const bytes = new Uint8Array(sealed);
      const plain = await crypto.subtle.decrypt(
        algorithm(context, bytes.slice(0, IV_BYTES)),
        key,
        bytes.slice(IV_BYTES),
      );
      return new TextDecoder().decode(plain);
    },
  };
};

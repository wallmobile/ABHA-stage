package com.mgrm.fidelius.keypairgen;
public class KeyMaterial {
	private final String privateKey, publicKey, x509PublicKey, nonce;
	public KeyMaterial(String a, String b, String c, String d) { privateKey = a; publicKey = b; x509PublicKey = c; nonce = d; }
	public String getPrivateKey() { return privateKey; }
	public String getPublicKey() { return publicKey; }
	public String getX509PublicKey() { return x509PublicKey; }
	public String getNonce() { return nonce; }
}

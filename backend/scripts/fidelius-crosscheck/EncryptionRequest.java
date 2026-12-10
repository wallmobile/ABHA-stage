package com.mgrm.fidelius.encryption;
public class EncryptionRequest {
	private final String stringToEncrypt, senderNonce, requesterNonce, senderPrivateKey, requesterPublicKey;
	public EncryptionRequest(String s, String sn, String rn, String spk, String rpk) { stringToEncrypt = s; senderNonce = sn; requesterNonce = rn; senderPrivateKey = spk; requesterPublicKey = rpk; }
	public String getStringToEncrypt() { return stringToEncrypt; }
	public String getSenderNonce() { return senderNonce; }
	public String getRequesterNonce() { return requesterNonce; }
	public String getSenderPrivateKey() { return senderPrivateKey; }
	public String getRequesterPublicKey() { return requesterPublicKey; }
}

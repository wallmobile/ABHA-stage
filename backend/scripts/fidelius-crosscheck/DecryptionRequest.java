package com.mgrm.fidelius.decryption;
public class DecryptionRequest {
	private final String encryptedData, requesterNonce, senderNonce, requesterPrivateKey, senderPublicKey;
	public DecryptionRequest(String e, String rn, String sn, String rpk, String spk) { encryptedData = e; requesterNonce = rn; senderNonce = sn; requesterPrivateKey = rpk; senderPublicKey = spk; }
	public String getEncryptedData() { return encryptedData; }
	public String getRequesterNonce() { return requesterNonce; }
	public String getSenderNonce() { return senderNonce; }
	public String getRequesterPrivateKey() { return requesterPrivateKey; }
	public String getSenderPublicKey() { return senderPublicKey; }
}

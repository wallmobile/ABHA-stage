package com.mgrm.fidelius.decryption;
public class DecryptionResponse {
	private final String decryptedData;
	public DecryptionResponse(String d) { decryptedData = d; }
	public String getDecryptedData() { return decryptedData; }
}

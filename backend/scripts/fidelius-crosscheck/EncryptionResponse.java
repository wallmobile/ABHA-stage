package com.mgrm.fidelius.encryption;
public class EncryptionResponse {
	private final String encryptedData;
	public EncryptionResponse(String d) { encryptedData = d; }
	public String getEncryptedData() { return encryptedData; }
}

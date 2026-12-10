package com.mgrm.fidelius;
import com.mgrm.fidelius.decryption.*;
import com.mgrm.fidelius.encryption.*;
import com.mgrm.fidelius.keypairgen.*;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
public class Main {
	// gkm | enc <plain-base64> <senderNonce> <requesterNonce> <senderPrivateKey> <requesterPublicKey> | dec <encrypted> <senderNonce> <requesterNonce> <requesterPrivateKey> <senderPublicKey>
	public static void main(String[] a) throws Exception {
		switch (a[0]) {
			case "gkm": { KeyMaterial k = new KeyPairGenController().generate(); System.out.println(k.getPrivateKey() + "\n" + k.getPublicKey() + "\n" + k.getX509PublicKey() + "\n" + k.getNonce()); break; }
			case "enc": { String plain = new String(Base64.getDecoder().decode(a[1]), StandardCharsets.UTF_8);
				System.out.println(new EncryptionController().encrypt(new EncryptionRequest(plain, a[2], a[3], a[4], a[5])).getEncryptedData()); break; }
			case "dec": { String out = new DecryptionController().decrypt(new DecryptionRequest(a[1], a[3], a[2], a[4], a[5])).getDecryptedData();
				System.out.println(Base64.getEncoder().encodeToString(out.getBytes(StandardCharsets.UTF_8))); break; }
			default: throw new IllegalArgumentException(a[0]);
		}
	}
}

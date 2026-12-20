# Physical device acceptance procedure

Use a deployed HTTPS instance with a trusted certificate. Use the phone's camera to scan the displayed QR code. Test on actual devices and record the model, OS, browser version, network pair and whether the connection used a relay.

| Pair                                    | Network                                  | Checks                                                                                                                                                            |
| --------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop Chrome or Edge ↔ Android Chrome | Same Wi-Fi                               | Camera QR pairing, approval and decline. Send in both directions.                                                                                                 |
| Desktop ↔ iPhone Safari                 | Same Wi-Fi                               | Code entry, multiple files, explicit receive approval, save and open from Files.                                                                                  |
| Android Chrome ↔ iPhone Safari          | Phone on cellular, other device on Wi-Fi | Pair and transfer in both directions. Test with ICE policy `all` and again with `relay`.                                                                          |
| Desktop ↔ supported receiving browser   | Same Wi-Fi and forced relay              | Send 5 GiB or more with sufficient free space. Test both the save picker and private-storage paths where available. Observe browser and OS memory and disk usage. |

For each large transfer, compare the original and received byte counts and compute SHA-256 on the exported files. Check that disconnection, decline and cancellation leave the source in the queue and do not report success. Verify pause and resume on a live connection, an expired invite, interrupted download cleanup, theme persistence and both languages. On phones, test screen locking separately and document what happens before returning to the foreground.

Useful independent verification commands include PowerShell `Get-FileHash -Algorithm SHA256 -LiteralPath <file>` and macOS `shasum -a 256 <file>`. Verify TURN using the app's **Via TURN** indicator and server allocation logs. Mobile viewport emulation only checks layout; this matrix is for device, filesystem and network behavior.

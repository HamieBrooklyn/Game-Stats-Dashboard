import AuthenticationServices
import UIKit

/// Signing in with Roblox, in the phone's own browser over the app. It comes back to gamestats://signed-in.
@MainActor final class Signer: NSObject, ASWebAuthenticationPresentationContextProviding {
    enum Failure: Error { case cancelled, other }
    private var session: ASWebAuthenticationSession?

    func browse(_ address: URL) async -> Result<URL, Failure> {
        await withCheckedContinuation { done in
            let session = ASWebAuthenticationSession(url: address, callbackURLScheme: "gamestats") { back, error in
                if let back { done.resume(returning: .success(back)) } else {
                    done.resume(returning: .failure((error as? ASWebAuthenticationSessionError)?.code == .canceledLogin ? .cancelled : .other))
                }
            }
            session.presentationContextProvider = self
            self.session = session
            session.start() // (when it can't, it says so to the same handler)
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
        }
    }
}

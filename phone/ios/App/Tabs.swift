import SwiftUI

/// The phone's own tab bar: Liquid Glass from iOS 26, whatever the phone has before that. What's open runs on under it.
struct Tabs: UIViewControllerRepresentable {
    let model: Model
    let tab: Tab
    let web: Web?

    func makeUIViewController(context: Context) -> Bar { Bar(model: model) }
    func updateUIViewController(_ bar: Bar, context: Context) { bar.show(tab, web) }

    final class Bar: UITabBarController, UITabBarControllerDelegate {
        private let model: Model
        private var web: Web?

        init(model: Model) {
            self.model = model
            super.init(nibName: nil, bundle: nil)
            delegate = self
            view.backgroundColor = Look.ground.ui
            tabBar.tintColor = Look.ink.ui
            viewControllers = Tab.allCases.map { tab in
                let holder = tab == .now ? UIHostingController(rootView: NowView(model: model)) : Holder()
                holder.view.backgroundColor = Look.ground.ui
                holder.tabBarItem = UITabBarItem(title: tab.label, image: UIImage(systemName: tab.icon), selectedImage: nil)
                holder.tabBarItem.accessibilityIdentifier = "tab-\(tab.rawValue)"
                return holder
            }
        }
        required init?(coder: NSCoder) { nil }

        func show(_ tab: Tab, _ web: Web?) {
            if self.web !== web {
                self.web?.view.removeFromSuperview()
                self.web = web
            }
            let index = Tab.allCases.firstIndex(of: tab) ?? 0
            if selectedIndex != index { selectedIndex = index }
            guard let web else { return }
            // One page view for all the tabs. On the first screen it waits behind it, so it's drawn before it's opened.
            if let holder = selectedViewController as? Holder {
                holder.setContentScrollView(web.view.scrollView, for: .bottom)
                put(web.view, in: holder.view)
            } else { put(web.view, in: view) }
        }

        private func put(_ page: UIView, in place: UIView) {
            guard page.superview !== place else { return }
            page.translatesAutoresizingMaskIntoConstraints = false
            page.accessibilityElementsHidden = place === view
            place.insertSubview(page, at: 0)
            place.keyboardLayoutGuide.usesBottomSafeArea = false
            NSLayoutConstraint.activate([
                page.topAnchor.constraint(equalTo: place.safeAreaLayoutGuide.topAnchor),
                page.leadingAnchor.constraint(equalTo: place.safeAreaLayoutGuide.leadingAnchor),
                page.trailingAnchor.constraint(equalTo: place.safeAreaLayoutGuide.trailingAnchor),
                page.bottomAnchor.constraint(equalTo: place.keyboardLayoutGuide.topAnchor), // (the bottom of the screen without a keyboard)
            ])
        }

        func tabBarController(_ bar: UITabBarController, shouldSelect next: UIViewController) -> Bool {
            guard let index = viewControllers?.firstIndex(of: next) else { return false }
            let tab = Tab.allCases[index]
            if tab == .more { model.choose(.more); return false } // a list over what's open
            if index == selectedIndex { top() }
            model.choose(tab)
            return true
        }

        /// The tab that's open, pressed again: back to the top
        private func top() {
            func scroll(in view: UIView) -> UIScrollView? { view as? UIScrollView ?? view.subviews.lazy.compactMap(scroll).first }
            guard let holder = selectedViewController?.view, let scroll = scroll(in: holder) else { return }
            scroll.setContentOffset(CGPoint(x: 0, y: -scroll.adjustedContentInset.top), animated: true)
        }
    }

    private final class Holder: UIViewController {}
}

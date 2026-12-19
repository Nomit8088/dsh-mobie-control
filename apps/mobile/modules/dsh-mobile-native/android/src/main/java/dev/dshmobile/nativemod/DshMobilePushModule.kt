package dev.dshmobile.nativemod

import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

class DshMobilePushModule : Module() {
  private fun push() = CetusPushNotifications.get(appContext.applicationContext)
  private val listener: (String) -> Unit = { event -> sendEvent(event) }

  override fun definition() = ModuleDefinition {
    Name("DshMobilePush")
    Events(CetusPushNotifications.STATE_CHANGED, CetusPushNotifications.OPENED)
    OnCreate { push().addListener(listener) }
    OnDestroy { push().removeListener(listener) }
    OnNewIntent { intent -> push().captureActivityIntent(intent) }
    OnActivityEntersForeground { push().captureActivityIntent(appContext.currentActivity?.intent) }

    AsyncFunction("getState") { push().snapshot() }
    AsyncFunction("requestToken") { promise: Promise -> push().requestToken { promise.resolve(it) } }.runOnQueue(Queues.MAIN)
    AsyncFunction("refreshToken") { scopeKey: String, tokenVersion: String, promise: Promise ->
      push().refreshToken(scopeKey, tokenVersion) { promise.resolve(it) }
    }.runOnQueue(Queues.MAIN)
    Function("setScope") { input: Map<String, Any?>? ->
      val scope = input?.let { CetusPushScope.parse(JSONObject(it)) }
      push().setScope(scope)
    }
    Function("prepareChannel") { scopeKey: String, tokenVersion: String, generation: Double ->
      push().prepareChannel(scopeKey, tokenVersion, positive(generation))
    }
    Function("bindChannel") { scopeKey: String, tokenVersion: String, generation: Double ->
      push().bindChannel(scopeKey, tokenVersion, positive(generation))
    }
    Function("retireChannel") { scopeKey: String, generation: Double -> push().retireChannel(scopeKey, positive(generation)) }
    Function("setPreferenceIntent") { scopeKey: String, hostId: String, revision: Double, kinds: List<String> ->
      require(CetusPushPolicy.hostId.matches(hostId) && kinds.toSet().size == kinds.size && CetusPushPolicy.kinds.containsAll(kinds))
      push().setPreferenceIntent(scopeKey, hostId, positive(revision), kinds.toSet())
    }
    Function("applyPreference") { scopeKey: String, generation: Double, hostId: String, revision: Double, subscriptions: List<Map<String, String>> ->
      require(CetusPushPolicy.hostId.matches(hostId) && subscriptions.size <= CetusPushPolicy.kinds.size)
      val byKind = subscriptions.associate { it.getValue("kind") to it.getValue("subscriptionId") }
      require(byKind.size == subscriptions.size)
      push().applyPreference(scopeKey, positive(generation), hostId, positive(revision), byKind)
    }
    Function("retireEvent") { scopeKey: String, hostId: String, eventId: String ->
      require(CetusPushPolicy.hostId.matches(hostId) && CetusPushPolicy.eventId.matches(eventId))
      push().retireEvent(scopeKey, hostId, eventId)
    }
    Function("setBotPreferenceIntent") { scopeKey: String, nodeId: String, botId: String, revision: Double, kinds: List<String> ->
      require(CetusPushPolicy.botNodeId.matches(nodeId) && CetusPushPolicy.botId.matches(botId) &&
        kinds.toSet().size == kinds.size && CetusPushPolicy.botKinds.containsAll(kinds))
      push().setBotPreferenceIntent(scopeKey, nodeId, botId, positive(revision), kinds.toSet())
    }
    Function("applyBotPreference") { scopeKey: String, generation: Double, nodeId: String, botId: String, revision: Double, subscriptions: List<Map<String, String>> ->
      require(CetusPushPolicy.botNodeId.matches(nodeId) && CetusPushPolicy.botId.matches(botId) &&
        subscriptions.size <= CetusPushPolicy.botKinds.size)
      val byKind = subscriptions.associate { it.getValue("kind") to it.getValue("subscriptionId") }
      require(byKind.size == subscriptions.size)
      push().applyBotPreference(scopeKey, positive(generation), nodeId, botId, positive(revision), byKind)
    }
    Function("retireBotEvent") { scopeKey: String, nodeId: String, botId: String, eventId: String ->
      require(CetusPushPolicy.botNodeId.matches(nodeId) && CetusPushPolicy.botId.matches(botId) &&
        CetusPushPolicy.botEventId.matches(eventId))
      push().retireBotEvent(scopeKey, nodeId, botId, eventId)
    }
    AsyncFunction("drainOpens") {
      val push = push()
      push.captureActivityIntent(appContext.currentActivity?.intent)
      push.drainOpens()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("ackOpen") { id: String -> push().ackOpen(id) }
    Function("matchesBotOpen") { scopeKey: String, deliveryId: String, nodeId: String, botId: String, kind: String, eventId: String ->
      push().matchesBotOpen(scopeKey, deliveryId, nodeId, botId, kind, eventId)
    }
  }

  private fun positive(value: Double): Long = requireNotNull(CetusPushPolicy.positiveInteger(value)) { "Invalid push revision or generation" }
}

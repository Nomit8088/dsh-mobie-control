package dev.dshmobile.nativemod

import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

class DshMobilePushModule : Module() {
  private fun push() = CetusPushNotifications.get(appContext.applicationContext)
  private val listener: (String, Map<String, Any?>?) -> Unit = { event, payload ->
    if (payload != null) sendEvent(event, payload) else sendEvent(event)
  }

  override fun definition() = ModuleDefinition {
    Name("DshMobilePush")
    Events(CetusPushNotifications.STATE_CHANGED, CetusPushNotifications.OPENED, CetusPushNotifications.FOREGROUND_EVENT)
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
    Function("setAppForeground") { foreground: Boolean ->
      push().setAppForeground(foreground)
    }
    Function("setDisplayPreferences") { scopeKey: String, privacyMode: String, targetLabels: Map<String, String> ->
      push().setDisplayPreferences(scopeKey, privacyMode, targetLabels)
    }
    Function("setDeliveryPreferences") { scopeKey: String, privacyMode: String, targetLabels: Map<String, String>, rules: String ->
      runCatching {
        push().setDisplayPreferences(scopeKey, privacyMode, targetLabels, CetusPushStore.parseDeliveryRules(org.json.JSONObject(rules)))
      }.getOrDefault(false)
    }
    Function("setGroupPreferenceIntent") { scopeKey: String, nodeId: String, groupId: String, shared: Boolean, revision: Double, kinds: List<String> ->
      val target = CetusPushPolicy.groupTargetKey(nodeId, groupId, shared)
      require(kinds.toSet().size == kinds.size && CetusPushPolicy.allowedKindsForTarget(target).containsAll(kinds))
      push().setGroupPreferenceIntent(scopeKey, nodeId, groupId, shared, positive(revision), kinds.toSet())
    }
    Function("applyGroupPreference") { scopeKey: String, generation: Double, nodeId: String, groupId: String, shared: Boolean, revision: Double, subscriptions: List<Map<String, String>> ->
      require(CetusPushPolicy.botNodeId.matches(nodeId) && CetusPushPolicy.groupId.matches(groupId) &&
        subscriptions.size <= CetusPushPolicy.groupKinds.size)
      val byKind = subscriptions.associate { it.getValue("kind") to it.getValue("subscriptionId") }
      require(byKind.size == subscriptions.size)
      push().applyGroupPreference(scopeKey, positive(generation), nodeId, groupId, shared, positive(revision), byKind)
    }
    Function("retireGroupEvent") { scopeKey: String, nodeId: String, groupId: String, shared: Boolean, eventId: String ->
      require(CetusPushPolicy.botNodeId.matches(nodeId) && CetusPushPolicy.groupId.matches(groupId) &&
        CetusPushPolicy.groupEventId.matches(eventId))
      push().retireGroupEvent(scopeKey, nodeId, groupId, shared, eventId)
    }
    Function("matchesGroupOpen") { scopeKey: String, deliveryId: String, nodeId: String, groupId: String, shared: Boolean, kind: String, eventId: String ->
      push().matchesGroupOpen(scopeKey, deliveryId, nodeId, groupId, shared, kind, eventId)
    }
    Function("claimOnlineEvent") { scopeKey: String, targetKey: String, eventId: String ->
      push().claimOnlineEvent(scopeKey, targetKey, eventId)
    }
  }

  private fun positive(value: Double): Long = requireNotNull(CetusPushPolicy.positiveInteger(value)) { "Invalid push revision or generation" }
}

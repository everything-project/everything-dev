import { StyleSheet, Text, View } from "react-native";

export interface RegistryWidgetItemProps {
  name: string;
  publisher?: string;
  description?: string;
  category?: string;
}

export function RegistryWidgetItem({
  name,
  publisher,
  description,
  category,
}: RegistryWidgetItemProps) {
  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.dot} />
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        {category ? <Text style={styles.category}>{category}</Text> : null}
      </View>
      {publisher ? <Text style={styles.publisher}>by {publisher}</Text> : null}
      {description ? (
        <Text style={styles.description} numberOfLines={2}>
          {description}
        </Text>
      ) : null}
    </View>
  );
}

export default RegistryWidgetItem;

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#111827",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#1f2937",
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 6,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#22c55e",
  },
  name: {
    color: "#f9fafb",
    fontSize: 16,
    fontWeight: "700",
    flexShrink: 1,
    flexGrow: 1,
  },
  category: {
    color: "#93c5fd",
    fontSize: 11,
    fontWeight: "600",
    backgroundColor: "#1e3a8a",
    borderRadius: 6,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  publisher: {
    color: "#9ca3af",
    fontSize: 12,
  },
  description: {
    color: "#6b7280",
    fontSize: 12,
    lineHeight: 16,
  },
});
